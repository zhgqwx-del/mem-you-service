import type { Pool } from "pg";
import { transaction } from "./db.ts";
import { ControlJournal, controlJournalCheckpoint } from "./lifecycle-journal.ts";
import { applyLifecycleIntent } from "./lifecycle-operations.ts";
import { ApiError } from "./protocol.ts";

export type LifecycleAdmission = {
  journal?: ControlJournal;
  run<T>(handler: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

export type RecoveryAdmission = { journalCheckpointSha256?: string; nativeCheckpointSha256?: string };

const unavailable = () => new ApiError(503, "LIFECYCLE_RECOVERY_UNAVAILABLE", "Memory lifecycle recovery could not be verified.", true);

export async function openLifecycle(database: Pool, directory: string | undefined, recovery?: RecoveryAdmission): Promise<LifecycleAdmission> {
  const expectedCheckpoint = recovery?.journalCheckpointSha256;
  if (recovery && (!directory || !expectedCheckpoint || !/^[a-f0-9]{64}$/.test(expectedCheckpoint))) throw unavailable();
  const connection = await database.connect();
  let held = false;
  const markLost = () => { held = false; };
  connection.on("error", markLost);
  const key = "hashtextextended(current_schema()::text, 4317)";
  try {
    const lease = directory ? "pg_try_advisory_lock" : "pg_try_advisory_lock_shared";
    held = (await connection.query<{ owned: boolean }>(`SELECT ${lease}(${key}) AS owned`)).rows[0]?.owned === true;
    if (!held) throw unavailable();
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
    let tail = Promise.resolve();
    return {
      ...(journal ? { journal } : {}),
      async run<T>(handler: () => Promise<T>) {
        if (!journal) {
          if (!held) throw unavailable();
          return handler();
        }
        const prior = tail;
        const turn = Promise.withResolvers<void>();
        tail = turn.promise;
        await prior;
        try {
          await reconcile();
          return await handler();
        } finally { turn.resolve(); }
      },
      async close() {
        await tail;
        connection.off("error", markLost);
        held = false;
        // Closing this dedicated connection releases the mode lease, including after partial startup.
        connection.release(true);
      },
    };
  } catch (error) {
    connection.off("error", markLost);
    connection.release(true);
    throw error;
  }
}
