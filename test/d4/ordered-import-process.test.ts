import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { connectDatabase, migrateDatabase } from "../../src/db.ts";
import { ControlJournal } from "../../src/lifecycle-journal.ts";
import { startMemoryServer } from "../../src/main.ts";
import { hash } from "../../src/protocol.ts";
import { launchMemoryProcess } from "./memory-process.ts";
import { postgresTools } from "./postgres-cold-copy.ts";
import { assertRoleConfiguration } from "./process-limits.ts";

const exec = promisify(execFile);
const tenant = "worker-tenant", owner = "worker-owner", entity = "worker-entity", stream = "worker-stream";
const domain = "hydration", system = "worker-record-service";
const older = "worker-source-old", survivor = "worker-source-unrelated";

function record(seq: number, sourceId: string, revision: number, value: number) {
  return { source_id: sourceId, source_group_id: sourceId, about_entity_id: entity, source_kind: "external_record",
    mode: "ordered_import", authority_kind: "external_committed", lifecycle: "active", domains: [domain], timezone: "UTC",
    occurred: { occurred_from: "2026-11-24T22:00:00Z", time_precision: "minute", timezone: "UTC", basis: "external_record" },
    content: { structured: { schema_id: "hydration.beverage", schema_version: 1,
      data: { value: String(value), unit: "ml", beverage_kind: "water" } } },
    external_record_ref: { system_id: system, record_id: sourceId, external_version: String(revision) },
    upstream_change: { stream_id: stream, stream_seq: seq, event_id: `worker-event-${seq}` },
  };
}

async function until<T>(read: () => Promise<T | undefined>, message: string, timeout = 5_000) {
  const deadline = performance.now() + timeout;
  do {
    const value = await read();
    if (value !== undefined) return value;
    await delay(20);
  } while (performance.now() < deadline);
  assert.fail(message);
}

async function signalOwnedWorker(apiPid: number, workerPid: number, signal: NodeJS.Signals) {
  const { stdout } = await exec("ps", ["-p", String(workerPid), "-o", "ppid="], { timeout: 1_000 });
  assert.equal(Number(stdout.trim()), apiPid, "Fault must target the worker of this disposable API");
  process.kill(workerPid, signal);
}

function releaseOrphan(pid: number) {
  try { process.kill(pid, "SIGCONT"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
}

test("a stopped or crashed ordered worker cannot publish uncommitted inputs across API generations", { timeout: 60_000 }, async t => {
  assertRoleConfiguration();
  const tools = await postgresTools();
  const root = await mkdtemp(join(tmpdir(), "diandi-020-worker-fault-"));
  const directory = join(root, "pg"), ledger = join(root, "ledger");
  const schema = "worker_fault_" + randomUUID().replaceAll("-", "");
  let postgres: Awaited<ReturnType<typeof tools.start>> | undefined;
  let database: ReturnType<typeof connectDatabase> | undefined;
  type Server = Awaited<ReturnType<typeof launchMemoryProcess>>;
  const servers = new Set<Server>();
  const suspended = new Set<number>();
  t.after(async () => {
    for (const pid of suspended) releaseOrphan(pid);
    try {
      for (const server of servers) await server.stop();
    } finally {
      try { await database?.end(); await postgres?.stop(); }
      finally { await rm(root, { recursive: true, force: true }); }
    }
  });
  await mkdir(ledger, { mode: 0o700 });
  await tools.initialize(directory);
  const pg = postgres = await tools.start(directory);
  const db = database = connectDatabase(pg.url, schema);
  await migrateDatabase(db, schema);
  const importer = randomUUID(), reader = randomUUID(), erasedReader = randomUUID(), eraser = randomUUID(), issuer = randomUUID();
  for (const [token, grant, type, actions] of [
    [importer, "importer", "trusted_importer", ["source.write", "operation.read"]],
    [reader, "reader", "trusted_adapter", ["context.read", "evidence.read"]],
    [erasedReader, "revoked-reader", "trusted_adapter", ["context.read", "evidence.read"]],
    [eraser, "eraser", "trusted_adapter", ["memory.erase", "operation.read"]],
  ] as const) {
    await db.query(`INSERT INTO grants (token_hash,tenant_id,owner_id,grant_id,agent_id,caller_type,policy_epoch,actions,entities,domains,streams)
      VALUES ($1,$2,$3,$4,'worker-agent',$5,1,$6,$7,$8,$9)`,
    [hash(token), tenant, owner, grant, type, actions, [entity], [domain], [stream]]);
  }
  await db.query(`INSERT INTO external_streams (tenant_id,owner_id,stream_id,system_id,applied_through_seq,highest_received_seq)
    VALUES ($1,$2,$3,$4,0,0)`, [tenant, owner, stream, system]);
  await db.query(`INSERT INTO lifecycle_service_clients (token_hash,tenant_id,owner_id,agent_id,actions)
    VALUES ($1,$2,$3,'worker-agent',ARRAY['access.manage'])`, [hash(issuer), tenant, owner]);

  async function boot(workerIntervalMs?: number) {
    const server = await launchMemoryProcess({ databaseUrl: pg.url, schema, ledger, managedIndex: false, workerIntervalMs });
    servers.add(server);
    const worker = await server.waitForWorker();
    assert.equal(new Set([pg.pid, server.pid, worker, process.pid]).size, 4);
    return { server, worker };
  }
  async function request(origin: Server, path: string, token: string, body?: object, key?: string) {
    const response = await fetch(origin.url + path, {
      method: body ? "POST" : "GET", signal: AbortSignal.timeout(4_000),
      headers: { authorization: `Bearer ${token}`, "x-diandi-expected-tenant": tenant, "x-diandi-expected-owner": owner,
        ...(body && { "content-type": "application/json" }), ...(key && { "idempotency-key": key }) },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }
  const put = (server: Server, body: ReturnType<typeof record>) => request(server, "/v1/sources:upsert", importer, body, body.upstream_change.event_id);
  const evidence = (server: Server, id: string, token = reader) => request(server, "/v1/evidence:batchGet", token,
    { refs: [{ kind: "source", id }], projection: "structured" });
  const context = (server: Server, seq: number, key: string) => request(server, "/v1/context:prepare", reader, {
    purpose: "respond_to_record", turn_ref: { session_id: "fault-context", turn_id: key }, about_entity_id: entity,
    domains: [domain], time_basis: "occurred", current_input: { text: "容量故障门禁", source_id: "worker-probe" },
    read_after: { external_barriers: [{ stream_id: stream, through_seq: seq }] }, deadline_ms: 100,
  }, key);
  const pending = (id: string) => db.query<{ status: string; applied_at: Date | null }>(
    "SELECT result->>'status' AS status,applied_at FROM operations WHERE operation_id=$1", [id]);
  const blockedApply = () => until(async () => {
    const row = (await db.query<{ pid: number }>(`SELECT pid FROM pg_stat_activity
      WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'INSERT INTO source_revisions%'`)).rows[0];
    return row?.pid;
  }, "Worker never entered the actual blocked import transaction");
  const water = async () => (await db.query<{ applied: number; highest: number; health: string }>(`SELECT
    applied_through_seq::int AS applied,highest_received_seq::int AS highest,health FROM external_streams`)).rows[0];
  const applied = (server: Server, id: string) => until(async () => {
    const result = await request(server, "/v1/operations/" + id, importer);
    assert.equal(result.status, 200);
    return result.body.status === "applied" ? result.body : undefined;
  }, "Worker failed to apply an accepted import after recovery");
  const assertPending = async (id: string) => assert.deepEqual((await pending(id)).rows, [{ status: "accepted", applied_at: null }]);
  let rejectedWorkerPid: number | undefined;
  await assert.rejects(startMemoryServer({
    database: db, port: 0, controlLedgerDirectory: ledger,
    orderedImportWorker: {
      connectionString: pg.url, schema,
      placeWorker(pid) {
        rejectedWorkerPid = pid;
        throw new Error("fixture worker placement failed");
      },
    },
  }), { message: "Memory ordered import worker did not become ready" });
  assert.ok(rejectedWorkerPid);
  assert.throws(() => process.kill(rejectedWorkerPid!, 0), { code: "ESRCH" });
  // A failed bootstrap must release its lease and leave no processes behind.
  const started = await boot();
  const first = started.server;
  const late = await put(first, record(2, survivor, 1, 580));
  assert.equal(late.status, 202);
  assert.equal(late.body.waiting_for_predecessor, true);
  assert.deepEqual(await water(), { applied: 0, highest: 2, health: "gap" });
  const gap = await context(first, 2, "gap-is-not-readable");
  assert.equal(gap.status, 504);
  assert.equal(gap.body.error.code, "FRESHNESS_TIMEOUT");
  assert.equal(gap.body.canonical_injection, undefined);

  const lock = await db.connect();
  const pauseStarted = performance.now();
  const predecessor = record(1, older, 1, 120);
  let firstReceipt;
  try {
    await lock.query("BEGIN");
    // Accept does not modify this relation. Apply cannot publish the first real revision while the fixture holds its lock.
    await lock.query("LOCK TABLE source_revisions IN SHARE MODE");
    firstReceipt = await put(first, predecessor);
    assert.equal(firstReceipt.status, 202);
    const stoppedBackend = await blockedApply();
    await signalOwnedWorker(first.pid, started.worker, "SIGSTOP");
    suspended.add(started.worker);
    const unavailable = await context(first, 2, "paused-worker-denies-freshness");
    assert.equal(unavailable.status, 504);
    assert.equal(unavailable.body.error.code, "FRESHNESS_TIMEOUT");
    assert.equal(unavailable.body.canonical_injection, undefined);
    const killedWorker = await first.waitForWorker(started.worker);
    suspended.delete(started.worker); // The coordinator terminated this timed-out worker before emitting its successor.
    await assertPending(firstReceipt.body.operation_id);
    const nextBackend = await blockedApply();
    assert.notEqual(nextBackend, stoppedBackend);
    await signalOwnedWorker(first.pid, killedWorker, "SIGKILL");
    const afterKill = await first.waitForWorker(killedWorker);
    assert.notEqual(afterKill, started.worker);
    await assertPending(firstReceipt.body.operation_id);
    await assertPending(late.body.operation_id);
    assert.equal((await water())?.applied, 0);
  } finally {
    await lock.query("ROLLBACK");
    lock.release();
  }
  assert.equal((await applied(first, firstReceipt.body.operation_id)).source_id, older);
  assert.equal((await applied(first, late.body.operation_id)).source_id, survivor);
  assert.deepEqual(await water(), { applied: 2, highest: 2, health: "healthy" });
  const repeated = await put(first, predecessor);
  assert.equal(repeated.body.operation_id, firstReceipt.body.operation_id);
  assert.equal(repeated.body.source_version, 1);
  assert.deepEqual((await db.query("SELECT source_id,head_version::int FROM sources ORDER BY source_id")).rows,
    [{ source_id: older, head_version: 1 }, { source_id: survivor, head_version: 1 }]);
  const positive = await context(first, 2, "recovered-watermark");
  assert.equal(positive.status, 200);
  assert.equal(positive.body.result_status, "ready");
  const pauseRecoveredMs = Math.round(performance.now() - pauseStarted);

  const recoveryStarted = performance.now();
  const finalLock = await db.connect();
  let correction;
  try {
    await finalLock.query("BEGIN");
    await finalLock.query("LOCK TABLE source_revisions IN SHARE MODE");
    correction = await put(first, record(3, older, 2, 910));
    assert.equal(correction.status, 202);
    await blockedApply();
    const orphan = await first.waitForWorker();
    await signalOwnedWorker(first.pid, orphan, "SIGSTOP");
    suspended.add(orphan);
    await first.crash();
    servers.delete(first);
    const lockPresent = async (seed: number) => (await db.query<{ held: boolean }>(`SELECT EXISTS (
      SELECT 1 FROM pg_locks WHERE locktype='advisory' AND mode='ExclusiveLock' AND granted AND objsubid=1
        AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
        AND classid::bigint=((hashtextextended(current_schema()::text,$1) >> 32) & 4294967295)
        AND objid::bigint=(hashtextextended(current_schema()::text,$1) & 4294967295)
    ) AS held`, [seed])).rows[0]?.held;
    await until(async () => await lockPresent(4317) === false ? true : undefined, "The old coordinator lease did not release");
    assert.equal(await lockPresent(4318), true, "The old import must still hold its own fence independently of the API lease");
    await assert.rejects(startMemoryServer({ database: db, port: 0, controlLedgerDirectory: ledger, workerIntervalMs: 0 }),
      { code: "LIFECYCLE_RECOVERY_UNAVAILABLE" });
    await assertPending(correction.body.operation_id);
    assert.equal((await water())?.applied, 2);
    // Resume a worker whose IPC owner is gone. Its database transaction must drain without making the correction visible.
    releaseOrphan(orphan);
    suspended.delete(orphan);
    await until(async () => await lockPresent(4318) === false ? true : undefined, "Exited coordinator's worker did not drain its transaction fence");
  } finally {
    await finalLock.query("ROLLBACK");
    finalLock.release();
  }
  await assertPending(correction.body.operation_id);
  const controls = (await boot(0)).server;
  assert.notEqual(controls.pid, first.pid);
  const blocked = await context(controls, 3, "new-coordinator-no-correction-yet");
  assert.equal(blocked.status, 504);
  assert.equal(blocked.body.canonical_injection, undefined);
  const erase = await request(controls, "/v1/forget", eraser,
    { mode: "erase", targets: { source_ids: [older] }, reason_code: "user_requested" }, "worker-delete");
  assert.equal(erase.status, 200);
  assert.equal(erase.body.local_enforced, true);
  const revoke = await request(controls, "/v1/access:apply", issuer,
    { grant_id: "revoked-reader", expected_policy_epoch: 1, status: "revoked" }, "worker-revoke");
  assert.equal(revoke.status, 200);
  assert.equal(revoke.body.local_enforced, true);
  assert.equal(await controls.stop(), 0);
  const recovered = (await boot()).server;
  const suppressed = await applied(recovered, correction.body.operation_id);
  assert.equal(suppressed.import_outcome, "policy_suppressed");
  assert.equal(suppressed.source_id, undefined);
  assert.equal(suppressed.source_version, undefined);
  assert.deepEqual(await water(), { applied: 3, highest: 3, health: "healthy" });
  assert.deepEqual((await db.query("SELECT version::int,document->'content' AS content FROM source_revisions WHERE source_id=$1", [older])).rows,
    [{ version: 1, content: null }]);
  const erased = await evidence(recovered, older);
  assert.equal(erased.body.results[0].status, "NOT_FOUND_OR_NOT_VISIBLE");
  assert.equal(erased.body.results[0].content, undefined);
  assert.equal((await evidence(recovered, survivor, erasedReader)).body.error.code, "GRANT_REVOKED");
  assert.equal((await evidence(recovered, survivor)).body.results[0].content.structured.data.value, "580");
  const journal = await ControlJournal.load(ledger, undefined, false);
  assert.deepEqual((await journal.intents()).map(entry => entry.operationId), [erase.body.operation_id, revoke.body.operation_id]);
  console.log("DIANDI-020 ordered worker fault checks " + JSON.stringify({
    postgresPid: pg.pid, apiGenerations: [first.pid, controls.pid, recovered.pid],
    workerBootstrapFailureRejectedBeforeListening: true,
    firstApiWorkerPids: first.observedWorkerPids(), gapDenied: true, pausedReadDenied: true, preCommitKills: 2,
    apiAbortedWithStoppedWorker: true, startupWhileOldWorkerFenceHeldDenied: true,
    acceptedInputsAppliedExactlyOnce: 2, oldCorrectionSuppressed: true, erasedContentReappeared: 0,
    revokedEvidenceReturned: 0, pauseRecoveredMs, coordinatorRecoveryMs: Math.round(performance.now() - recoveryStarted),
  }));
});
