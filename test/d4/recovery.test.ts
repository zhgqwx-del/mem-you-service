import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { connectDatabase, migrateDatabase, verifySchema } from "../../src/db.ts";
import { openLifecycle } from "../../src/lifecycle-admission.ts";
import { ControlJournal } from "../../src/lifecycle-journal.ts";
import { startMemoryServer } from "../../src/main.ts";
import { fingerprint, hash } from "../../src/protocol.ts";
import { clusterManifest, copyColdCluster, postgresTools } from "./postgres-cold-copy.ts";

const schema = "d4_recovery";
const tenant = "d4-recovery-tenant";
const owner = "d4-recovery-owner";
const entity = "d4-recovery-self";
const agent = "d4-recovery-agent";
const stream = "d4-recovery-outbox";
const system = "d4-fixture-record-service";
const runtimeRole = "d4_memory_runtime";
const tokens = { reader: "d4-recovery-keep", revoked: "d4-recovery-revoked", importer: "d4-recovery-import",
  eraser: "d4-recovery-erase", access: "d4-recovery-control" };
const postgres = await postgresTools();
type Cluster = Awaited<ReturnType<typeof postgres.start>>;
type Database = ReturnType<typeof connectDatabase>;

function externalRecord(sequence: number, amount: string) {
  return {
    source_id: `d4-source-${sequence}`, source_group_id: `d4-group-${sequence}`,
    about_entity_id: entity, source_kind: "external_record", mode: "ordered_import", authority_kind: "external_committed",
    lifecycle: "active", domains: ["hydration"], timezone: "Asia/Shanghai",
    content: { structured: { schema_id: "hydration.beverage", schema_version: 1,
      data: { value: amount, unit: "ml", beverage_kind: "water" } } },
    upstream_change: { stream_id: stream, stream_seq: sequence, event_id: `d4-event-${sequence}` },
    external_record_ref: { system_id: system, record_id: `d4-record-${sequence}`, external_version: "v1" },
    occurred: { occurred_from: "2026-11-24T14:30:00+08:00", time_precision: "minute", timezone: "Asia/Shanghai", basis: "external_record" },
  };
}

async function seed(database: Database) {
  await migrateDatabase(database, schema);
  await database.query(`CREATE ROLE ${runtimeRole} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
    GRANT USAGE ON SCHEMA ${schema} TO ${runtimeRole};
    GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA ${schema} TO ${runtimeRole};
    GRANT USAGE ON ALL SEQUENCES IN SCHEMA ${schema} TO ${runtimeRole}`);
  const grants = [
    { token: tokens.reader, actions: ["evidence.read", "operation.read"], type: "trusted_adapter" },
    { token: tokens.revoked, actions: ["evidence.read", "operation.read"], type: "trusted_adapter" },
    { token: tokens.importer, actions: ["source.write", "operation.read"], type: "trusted_importer" },
    { token: tokens.eraser, actions: ["memory.erase", "operation.read"], type: "trusted_adapter" },
  ];
  for (const grant of grants) {
    await database.query(`INSERT INTO grants (token_hash,tenant_id,owner_id,grant_id,agent_id,caller_type,policy_epoch,actions,entities,domains,streams)
      VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8,$9,$10)`,
    [hash(grant.token), tenant, owner, grant.token, agent, grant.type, grant.actions, [entity], ["hydration"], [stream]]);
  }
  await database.query("INSERT INTO lifecycle_service_clients (token_hash,tenant_id,owner_id,agent_id,actions) VALUES ($1,$2,$3,$4,$5)",
    [hash(tokens.access), tenant, owner, agent, ["access.manage"]]);
  await database.query(`INSERT INTO external_streams (tenant_id,owner_id,stream_id,system_id,applied_through_seq,highest_received_seq)
    VALUES ($1,$2,$3,$4,10,10)`, [tenant, owner, stream, system]);
}

function runtimeDatabase(cluster: Cluster) {
  const target = new URL(cluster.url);
  target.username = runtimeRole;
  return connectDatabase(target.href, schema);
}

async function memory(cluster: Cluster, journal: string, recovery?: { journalCheckpointSha256?: string }) {
  const database = runtimeDatabase(cluster);
  try {
    const server = await startMemoryServer({ database, controlLedgerDirectory: journal, port: 0, workerIntervalMs: 15, recovery });
    let stopped: Promise<void> | undefined;
    return {
      async request(path: string, token: string, body?: unknown, key?: string) {
        const headers: Record<string, string> = { Authorization: "Bearer " + token };
        if (body) headers["Content-Type"] = "application/json";
        if (key) headers["Idempotency-Key"] = key;
        const response = await fetch(server.url + path, {
          method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined, headers, signal: AbortSignal.timeout(4_000),
        });
        const value = await response.json();
        assert.equal(value.api_version, "v1");
        return { status: response.status, body: value };
      },
      close() {
        stopped ??= server.close().finally(() => database.end());
        return stopped;
      },
    };
  } catch (error) {
    await database.end();
    throw error;
  }
}

type Memory = Awaited<ReturnType<typeof memory>>;

async function apply(server: Memory, record: ReturnType<typeof externalRecord>) {
  const input = await server.request("/v1/sources:upsert", tokens.importer, record, record.upstream_change.event_id);
  assert.equal(input.status, 202, JSON.stringify(input.body));
  const deadline = Date.now() + 4_000;
  do {
    const current = await server.request("/v1/operations/" + input.body.operation_id, tokens.importer);
    if (current.status === 200 && current.body.status === "applied") return current.body;
    await delay(18);
  } while (Date.now() < deadline);
  assert.fail("The ordered import did not apply");
}

function evidence(server: Memory, id: string, token = tokens.reader) {
  return server.request("/v1/evidence:batchGet", token, { refs: [{ kind: "source", id }], projection: "structured" });
}

async function streamPosition(db: Database) {
  const row = (await db.query("SELECT applied_through_seq,highest_received_seq,health FROM external_streams WHERE stream_id=$1", [stream])).rows[0]!;
  return { applied: Number(row.applied_through_seq), highest: Number(row.highest_received_seq), health: row.health };
}

async function indexedAmount(db: Database, id: string) {
  const result = await db.query(`SELECT document#>>'{content,structured,data,value}' AS amount FROM source_revisions
    WHERE (tenant_id,owner_id,source_id)=($1,$2,$3)`, [tenant, owner, id]);
  return result.rows[0]?.amount;
}

test("D4 C17 restores a cold PostgreSQL backup while keeping independent delete and revoke controls", { timeout: 65_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "diandi-d4-pg-recovery-"));
  const cleanups: Array<() => Promise<void>> = [];
  t.after(async () => {
    const failures: unknown[] = [];
    while (cleanups.length) {
      try { await cleanups.pop()!(); }
      catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, "The disposable recovery fixture did not shut down cleanly");
    await rm(root, { recursive: true, force: true });
  });
  const start = async (data: string) => {
    const cluster = await postgres.start(data);
    cleanups.push(cluster.stop);
    return cluster;
  };
  const connect = (cluster: Cluster) => {
    const pool = connectDatabase(cluster.url, schema);
    let closed: Promise<void> | undefined;
    const close = () => closed ??= pool.end();
    cleanups.push(close);
    return { pool, close };
  };
  const open = async (cluster: Cluster, journal: string, recovery?: { journalCheckpointSha256?: string }) => {
    const runtime = await memory(cluster, journal, recovery);
    cleanups.push(runtime.close);
    return runtime;
  };
  const sourceData = join(root, "primary-data");
  const backup = join(root, "backup-data");
  const currentJournal = join(root, "independent-current-control");
  const oldJournal = join(root, "older-copy-of-control");
  await mkdir(currentJournal, { mode: 0o700 });
  await postgres.initialize(sourceData);
  const primary = await start(sourceData);
  const initialAdmin = connect(primary);
  await seed(initialAdmin.pool);
  const beforeBackup = await open(primary, currentJournal);
  const eraseTarget = externalRecord(11, "631");
  const preserved = externalRecord(12, "245");
  const postBackup = externalRecord(13, "812");
  const erasedImport = await apply(beforeBackup, eraseTarget);
  await apply(beforeBackup, preserved);
  assert.deepEqual(await streamPosition(initialAdmin.pool), { applied: 12, highest: 12, health: "healthy" });
  const oldResult = await evidence(beforeBackup, eraseTarget.source_id, tokens.revoked);
  assert.equal(oldResult.status, 200);
  assert.match(JSON.stringify(oldResult.body.results), /"631"/);

  await beforeBackup.close();
  await initialAdmin.close();
  await primary.stop();
  const backupCutoffMs = Date.now();
  const backupBegin = performance.now();
  await copyColdCluster(sourceData, backup);
  await cp(currentJournal, oldJournal, { recursive: true, preserveTimestamps: true });
  const expectedBackup = await clusterManifest(backup);
  assert.deepEqual(expectedBackup, await clusterManifest(sourceData));
  const backupMs = Math.round(performance.now() - backupBegin);

  const resumed = await start(sourceData);
  const liveAdmin = connect(resumed);
  const live = await open(resumed, currentJournal);
  const erase = await live.request("/v1/forget", tokens.eraser,
    { mode: "erase", reason_code: "user_requested", targets: { source_ids: [eraseTarget.source_id] } }, "d4-erase-after-backup");
  assert.equal(erase.status, 200, JSON.stringify(erase.body));
  const revoke = await live.request("/v1/access:apply", tokens.access,
    { status: "revoked", grant_id: tokens.revoked, expected_policy_epoch: 1 }, "d4-revoke-after-backup");
  assert.equal(revoke.status, 200, JSON.stringify(revoke.body));
  assert.equal(revoke.body.policy_epoch, 2);
  await apply(live, postBackup);
  assert.deepEqual(await streamPosition(liveAdmin.pool), { applied: 13, highest: 13, health: "healthy" });
  await live.close();
  await liveAdmin.close();
  await resumed.stop();
  const simulatedIncidentMs = Date.now();
  const trustedJournal = await ControlJournal.load(currentJournal, undefined);
  const entries = await trustedJournal.intents();
  assert.deepEqual(entries.map(entry => entry.operationId), [erase.body.operation_id, revoke.body.operation_id]);
  const journalCheckpointSha256 = fingerprint({ identity: trustedJournal.identity, entries });
  assert.equal((await ControlJournal.load(oldJournal, undefined)).identity, trustedJournal.identity);

  // This deliberately proves the stale cluster has sensitive state before reopening Memory.
  const negativeData = join(root, "negative-restored-data");
  await copyColdCluster(backup, negativeData);
  const stale = await start(negativeData);
  const staleAdmin = connect(stale);
  assert.equal(await indexedAmount(staleAdmin.pool, eraseTarget.source_id), "631");
  const oldGrant = (await staleAdmin.pool.query("SELECT revoked,policy_epoch FROM grants WHERE grant_id=$1", [tokens.revoked])).rows[0]!;
  assert.deepEqual(oldGrant, { revoked: false, policy_epoch: "1" });
  await assert.rejects(open(stale, oldJournal, { journalCheckpointSha256 }), { code: "LIFECYCLE_RECOVERY_UNAVAILABLE" });
  await assert.rejects(open(stale, currentJournal, {}), { code: "LIFECYCLE_RECOVERY_UNAVAILABLE" });
  assert.equal(await indexedAmount(staleAdmin.pool, eraseTarget.source_id), "631");
  await staleAdmin.close();
  await stale.stop();

  const restoreStarted = performance.now();
  const restoredData = join(root, "restored-data");
  await copyColdCluster(backup, restoredData);
  assert.deepEqual(await clusterManifest(restoredData), expectedBackup);
  const restored = await start(restoredData);
  const admin = connect(restored);
  await verifySchema(admin.pool);

  // Verify the latest control checkpoint and apply it while the HTTP listener is
  // still closed. SQL index maintenance uses a separate fixture operator identity.
  const restoring = runtimeDatabase(restored);
  try {
    const gate = await openLifecycle(restoring, currentJournal, { journalCheckpointSha256 });
    await gate.close();
  } finally { await restoring.end(); }
  assert.equal(await indexedAmount(admin.pool, eraseTarget.source_id), null);
  const indexStart = performance.now();
  await admin.pool.query(`REINDEX SCHEMA ${schema}`);
  const indexRebuildMs = Math.round(performance.now() - indexStart);
  const restoredMemory = await open(restored, currentJournal, { journalCheckpointSha256 });
  const first = await evidence(restoredMemory, eraseTarget.source_id);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.results, [{ ref: { kind: "source", id: eraseTarget.source_id }, status: "NOT_FOUND_OR_NOT_VISIBLE" }]);
  assert.equal(await indexedAmount(admin.pool, eraseTarget.source_id), null);
  const oldReader = await evidence(restoredMemory, preserved.source_id, tokens.revoked);
  assert.equal(oldReader.status, 403);
  assert.equal(oldReader.body.error.code, "GRANT_REVOKED");
  const keep = await evidence(restoredMemory, preserved.source_id);
  assert.equal(keep.status, 200);
  assert.match(JSON.stringify(keep.body.results), /"245"/);
  const replayErase = await restoredMemory.request("/v1/operations/" + erase.body.operation_id, tokens.eraser);
  assert.equal(replayErase.status, 200);
  assert.equal(replayErase.body.operation_id, erase.body.operation_id);
  const replayRevoke = await restoredMemory.request("/v1/access:apply", tokens.access,
    { status: "revoked", grant_id: tokens.revoked, expected_policy_epoch: 1 }, "d4-revoke-after-backup");
  assert.equal(replayRevoke.status, 200, JSON.stringify(replayRevoke.body));
  assert.equal(replayRevoke.body.operation_id, revoke.body.operation_id);
  const restoredPosition = await streamPosition(admin.pool);
  assert.deepEqual(restoredPosition, { applied: 12, highest: 12, health: "healthy" });
  const beforeReplay = await evidence(restoredMemory, postBackup.source_id);
  assert.deepEqual(beforeReplay.body.results, [{ ref: { kind: "source", id: postBackup.source_id }, status: "NOT_FOUND_OR_NOT_VISIBLE" }]);
  await apply(restoredMemory, postBackup);
  const replayPosition = await streamPosition(admin.pool);
  assert.deepEqual(replayPosition, { applied: 13, highest: 13, health: "healthy" });
  assert.equal(await indexedAmount(admin.pool, postBackup.source_id), "812");
  const replayImport = await restoredMemory.request("/v1/sources:upsert", tokens.importer, eraseTarget, eraseTarget.upstream_change.event_id);
  assert.ok([200, 202].includes(replayImport.status));
  assert.equal(replayImport.body.operation_id, erasedImport.operation_id);
  assert.equal((await evidence(restoredMemory, eraseTarget.source_id)).body.results[0]?.status, "NOT_FOUND_OR_NOT_VISIBLE");
  const rtoMs = Math.round(performance.now() - restoreStarted);
  const rpoMs = simulatedIncidentMs - backupCutoffMs;
  assert.ok(rpoMs >= 0 && rpoMs <= 300_000);
  assert.ok(rtoMs >= 0 && rtoMs <= 3_600_000);
  console.log("DIANDI-005 PostgreSQL restore evidence " + JSON.stringify({ scope: "disposable cold cluster fixture", postgres: postgres.version,
    backup: { ...expectedBackup, writeMs: backupMs }, indexRebuildMs, rpoMs, rtoMs, controlCheckpoint: journalCheckpointSha256,
    controlsReplayed: entries.length, staleSameIdentityDenied: true, missingCheckpointDenied: true, erasedSourceReturned: false,
    revokedTokenReturned: false, restoredPosition, replayPosition, ordinaryEventsMissingAtFirstRead: 1, ordinaryEventsMissingAfterReplay: 0 }));
});
