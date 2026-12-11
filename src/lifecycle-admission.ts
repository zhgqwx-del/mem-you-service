import { setTimeout as delay } from "node:timers/promises";
import type { Pool, PoolClient } from "pg";
import { transaction } from "./db.ts";
import { ControlJournal, controlJournalCheckpoint } from "./lifecycle-journal.ts";
import { applyLifecycleIntent } from "./lifecycle-operations.ts";
import { coordinatorIdentity, lifecycleLock, workerDrained, type CoordinatorIdentity } from "./ordered-import-fence.ts";
import { ApiError } from "./protocol.ts";

export type LifecycleAdmission = {
  journal?: ControlJournal;
  orderedWorkerCoordinator(): Promise<CoordinatorIdentity>;
  drainOrderedWorker(): Promise<void>;
  withdrawOrderedWorkerAdmission(): void;
  run<T>(handler: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

export type RecoveryAdmission = { journalCheckpointSha256?: string; nativeCheckpointSha256?: string };

const unavailable = () => new ApiError(503, "LIFECYCLE_RECOVERY_UNAVAILABLE", "Memory lifecycle recovery could not be verified.", true);
const admissionLock = "hashtextextended(current_schema()::text, 4319)";

export async function openLifecycle(database: Pool, directory: string | undefined, recovery?: RecoveryAdmission): Promise<LifecycleAdmission> {
  const expectedCheckpoint = recovery?.journalCheckpointSha256;
  if (recovery && (!directory || !expectedCheckpoint || !/^[a-f0-9]{64}$/.test(expectedCheckpoint))) throw unavailable();
  const connection = await database.connect();
  let admission: PoolClient | undefined;
  let held = false;
  let released = false;
  let active = false;
  let tail = Promise.resolve();
  const markLost = () => {
    held = false;
    if (active) void tail.then(releaseLease);
  };
  const releaseLease = () => {
    if (released) return;
    held = false;
    released = true;
    connection.off("error", markLost);
    connection.release(true);
    admission?.off("error", markLost);
    admission?.release(true);
  };
  connection.on("error", markLost);
  try {
    const lease = directory ? "pg_try_advisory_lock" : "pg_try_advisory_lock_shared";
    held = (await connection.query<{ owned: boolean }>(`SELECT ${lease}(${lifecycleLock}) AS owned`)).rows[0]?.owned === true;
    if (!held) throw unavailable();
    // Keep draining requests fenced on a separate session if the coordinator connection alone is lost.
    if (directory) {
      admission = await database.connect();
      admission.on("error", markLost);
    }
    const acquireAdmission = { text: `SELECT ${lease}(${admissionLock}) AS owned`, query_timeout: 1_000 };
    const draining = (await (admission ?? connection).query<{ owned: boolean }>(acquireAdmission)).rows[0]?.owned;
    if (!held || !draining) throw unavailable();
    // The exclusive lease may have just moved from an exited API whose worker transaction still holds its fence.
    if (!await workerDrained(connection)) throw unavailable();
    const identity = (await connection.query<{ journal_id: string }>("SELECT journal_id FROM lifecycle_storage WHERE active")).rows[0];
    if (identity && !directory) throw unavailable();
    // A restored cluster must already be bound to the independent journal in its backup.
    if (recovery && !identity) throw unavailable();
    const journal = directory ? await ControlJournal.load(directory, identity?.journal_id) : undefined;
    if (journal && !identity) {
      await connection.query("INSERT INTO lifecycle_storage (active,journal_id) VALUES (true,$1)", [journal.identity]);
    }
    async function reconcile(checkpoint?: string): Promise<void> {
      if (!held) throw unavailable();
      if (!journal) return;
      try {
        const entries = await journal.intents();
        // Check exactly the snapshot used for replay, before applying any entry from it.
        if (checkpoint && controlJournalCheckpoint(journal.identity, entries) !== checkpoint) throw unavailable();
        const identities = new Set(entries.map(entry => entry.operationId));
        const applied = new Set((await database.query<{ operation_id: string }>("SELECT operation_id FROM lifecycle_operations"))
          .rows.map(row => row.operation_id));
        if (identities.size !== entries.length || [...applied].some(id => !identities.has(id))) throw unavailable();
        for (const entry of entries) {
          if (!held) throw unavailable();
          if (!applied.has(entry.operationId)) await transaction(database, client => applyLifecycleIntent(client, entry));
        }
      } catch {
        throw unavailable();
      }
      if (!held) throw unavailable();
    }
    await reconcile(expectedCheckpoint);
    active = true;
    return {
      ...(journal ? { journal } : {}),
      async orderedWorkerCoordinator() {
        if (!journal || !held) throw unavailable();
        return coordinatorIdentity(connection);
      },
      async drainOrderedWorker() {
        const deadline = performance.now() + 1_000;
        try {
          while (held && performance.now() < deadline) {
            if (await workerDrained(connection)) return;
            await delay(20);
          }
        } catch {
          // Fall through to the same fail-closed state if the database cannot prove rollback.
        }
        releaseLease();
        throw unavailable();
      },
      withdrawOrderedWorkerAdmission: releaseLease,
      async run<T>(handler: () => Promise<T>) {
        if (!held) throw unavailable();
        if (!journal) {
          return handler();
        }
        const prior = tail;
        const turn = Promise.withResolvers<void>();
        tail = turn.promise;
        await prior;
        try {
          await reconcile();
          const result = await handler();
          if (!held) throw unavailable();
          try {
            const confirm = { text: "SELECT 1", query_timeout: 1_000 };
            await connection.query(confirm);
          } catch {
            markLost();
            throw unavailable();
          }
          if (!held) throw unavailable();
          return result;
        } finally { turn.resolve(); }
      },
      async close() {
        await tail;
        // Closing this dedicated connection releases the mode lease, including after partial startup.
        releaseLease();
      },
    };
  } catch (error) {
    releaseLease();
    throw error;
  }
}
