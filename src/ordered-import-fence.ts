import type { PoolClient } from "pg";

export type CoordinatorIdentity = { pid: number; startedAt: string };

export const lifecycleLock = "hashtextextended(current_schema()::text, 4317)";
export const orderedWorkerLock = "hashtextextended(current_schema()::text, 4318)";

export async function workerDrained(client: PoolClient): Promise<boolean> {
  const acquire = { text: `SELECT pg_try_advisory_lock_shared(${orderedWorkerLock}) AS owned`, query_timeout: 1_000 };
  const acquired = await client.query<{ owned: boolean }>(acquire);
  if (!acquired.rows[0]?.owned) return false;
  const release = { text: `SELECT pg_advisory_unlock_shared(${orderedWorkerLock}) AS released`, query_timeout: 1_000 };
  const released = await client.query<{ released: boolean }>(release);
  return released.rows[0]?.released === true;
}

export async function coordinatorIdentity(client: PoolClient): Promise<CoordinatorIdentity> {
  const identity = (await client.query<CoordinatorIdentity>(
    `SELECT pid,extract(epoch FROM backend_start)::text AS "startedAt"
       FROM pg_stat_activity WHERE pid=pg_backend_pid()`,
  )).rows[0];
  if (!identity) throw new Error("Ordered import coordinator identity is unavailable");
  return identity;
}

export async function assertOrderedWorkerAdmission(client: PoolClient, coordinator: CoordinatorIdentity): Promise<void> {
  await client.query("SET LOCAL statement_timeout='850ms'");
  await client.query("SET LOCAL idle_in_transaction_session_timeout='1000ms'");
  // Hold this fence until the import commits or rolls back. Successors check it before admitting reads or reconciling controls.
  const guarded = (await client.query<{ owned: boolean }>(
    `SELECT pg_try_advisory_xact_lock(${orderedWorkerLock}) AS owned`,
  )).rows[0]?.owned;
  if (!guarded) throw new Error("An ordered import transaction is already active");
  // A paused child that resumes after the coordinator lost its lease cannot begin a new import.
  const current = (await client.query<{ valid: boolean }>(`
    SELECT EXISTS (
      SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid
      WHERE l.locktype='advisory' AND l.mode='ExclusiveLock' AND l.granted AND l.objsubid=1
        AND l.database=(SELECT oid FROM pg_database WHERE datname=current_database())
        AND l.classid::bigint=((${lifecycleLock} >> 32) & 4294967295)
        AND l.objid::bigint=(${lifecycleLock} & 4294967295)
        AND l.pid=$1 AND extract(epoch FROM a.backend_start)=$2::numeric
    ) AS valid`, [coordinator.pid, coordinator.startedAt])).rows[0]?.valid;
  if (!current) throw new Error("The ordered import coordinator lease is no longer held");
}
