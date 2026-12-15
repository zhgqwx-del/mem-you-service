import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { connectDatabase, migrateDatabase } from "../../../src/db.ts";
import type { RecoveryAdmission } from "../../../src/lifecycle-admission.ts";
import { ControlJournal, controlJournalCheckpoint } from "../../../src/lifecycle-journal.ts";
import { startMemoryServer } from "../../../src/main.ts";
import { nativeRecoveryCheckpoint } from "../../../src/native-chat-recovery.ts";
import { hash } from "../../../src/protocol.ts";
import { fixtureMemoryRoles, fixtureOrderedWorker, placeFixtureMemoryApi } from "../../../test/d4/ordered-worker-fixture.ts";
import { clusterManifest, copyColdCluster, postgresTools } from "../../../test/d4/postgres-cold-copy.ts";
import { alice, bob } from "./issuer.ts";

const schema = "native_correction_restore";
const runtimeRole = "native_recovery_runtime";
const auditRole = "native_recovery_audit";
const slot = "reply-style";
const scope = [alice.tenant_id, alice.owner_id];
const headers = { "x-diandi-expected-tenant": alice.tenant_id, "x-diandi-expected-owner": alice.owner_id };

type Delivery = { key: string; bytes: string; document: { source_id: string; content: { text: string };
  origin_ref: { conversation_id: string; item_id: string } } };
type Projection = { ref: { kind: "memory"; id: string; version: number }; source_refs: [{ kind: "source"; id: string; version: number }] };
type Baseline = { sessionId: string; delivery: Delivery; projection: Projection };
type Backup = { kind: "backup"; baseline: [Baseline, Baseline, Baseline, Baseline, Baseline] };
type Apply = { kind: "apply"; orderedCorrections: [Delivery, Delivery]; controlledCorrections: [Delivery, Delivery]; unsent: [Delivery, Delivery] };
type Restore = { kind: "restore"; notDerived: Delivery };

async function exchange<T extends { kind: string }>(message: object, kind: T["kind"]): Promise<T | undefined> {
  assert.ok(process.send, "Run the correction recovery drill from the adjacent Agent worktree");
  const reply = once(process, "message", { signal: AbortSignal.timeout(72_000) });
  process.send(message);
  const command = (await reply)[0] as T | "stop";
  if (command === "stop") return;
  assert.equal(command.kind, kind);
  return command;
}

test("DIANDI-015 independently audits PostgreSQL rollback, recovery admission and original correction order", { timeout: 205_000 }, async () => {
  await placeFixtureMemoryApi();
  const native = JSON.parse(process.env.DIANDI_TEST_NATIVE_JSON ?? "") as {
    agentId: string; sourceSystemId: string; token: string; controlToken: string; evidenceToken: string;
  };
  assert.ok(native.evidenceToken);
  const tools = await postgresTools();
  const root = await mkdtemp(join(tmpdir(), "diandi-correction-cold-recovery-"));
  const liveData = join(root, "live"), backupData = join(root, "backup"), restoredData = join(root, "restored");
  const ledger = join(root, "control-authority"), correctionLedger = join(root, "native-authority");
  let cluster: Awaited<ReturnType<typeof tools.start>> | undefined;
  let server: Awaited<ReturnType<typeof startMemoryServer>> | undefined;
  let runtime: ReturnType<typeof connectDatabase> | undefined;
  let audit: ReturnType<typeof connectDatabase> | undefined;

  function roleUrl(role: string) {
    assert.ok(cluster);
    const url = new URL(cluster.url);
    url.username = role;
    return url.href;
  }
  async function open(interval = 20, recovery?: RecoveryAdmission) {
    assert.equal(server, undefined);
    const connectionString = roleUrl(runtimeRole);
    const pool = connectDatabase(connectionString, schema);
    let listener: Awaited<ReturnType<typeof startMemoryServer>> | undefined;
    try {
      listener = await startMemoryServer({ database: pool, port: 0, workerIntervalMs: interval, enableNativeChat: true,
        enableNativeChatDerivation: true, controlLedgerDirectory: ledger, nativeRecoveryDirectory: correctionLedger, recovery,
        orderedImportWorker: fixtureOrderedWorker(connectionString, schema) });
      const limits = await fixtureMemoryRoles(listener);
      runtime = pool;
      server = listener;
      return { url: listener.url, ...(limits ? { roles: { ...limits,
        postgresPid: cluster!.pid, postgresLimits: cluster!.limits } } : {}) };
    } catch (error) {
      try { await listener?.close(); } finally { await pool.end(); }
      throw error;
    }
  }
  async function close() {
    const listener = server, connection = runtime;
    server = undefined; runtime = undefined;
    try { await listener?.close(); }
    finally { await connection?.end(); }
  }
  async function stopCluster() {
    const pg = cluster, reader = audit;
    cluster = undefined; audit = undefined;
    try { await close(); }
    finally { try { await reader?.end(); } finally { await pg?.stop(); } }
  }
  async function post(path: string, token: string, body: object | string, extra: Record<string, string> = {}) {
    assert.ok(server);
    const response = await fetch(`${server.url}${path}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { ...headers, authorization: `Bearer ${token}`, "content-type": "application/json", ...extra }, signal: AbortSignal.timeout(4_000) });
    return { status: response.status, payload: await response.json() };
  }
  const read = (sessionId: string, version: number) => post("/v1/native-chat:evidence", native.evidenceToken,
    { source_system_id: native.sourceSystemId, conversation_id: sessionId, slot, version });
  const source = async (delivery: Delivery) => (await audit!.query<{ document: { lifecycle: string; content?: unknown } }>(
    `SELECT document FROM source_revisions WHERE (tenant_id,owner_id,source_id)=($1,$2,$3)`, [...scope, delivery.document.source_id])).rows[0];
  const job = async (delivery: Delivery) => (await audit!.query<{ status: string; sequence: number }>(
    `SELECT status,job_sequence::int AS sequence FROM native_chat_derivation_jobs WHERE (tenant_id,owner_id,source_id)=($1,$2,$3)`,
    [...scope, delivery.document.source_id])).rows[0];
  const revisions = async (entry: Baseline) => (await audit!.query<{ version: number; source_id: string; document: object; erased: boolean }>(
    `SELECT r.version::int,r.source_id,r.document,m.erased FROM memories m JOIN memory_revisions r USING (tenant_id,owner_id,memory_id)
    WHERE (m.tenant_id,m.owner_id,m.memory_id)=($1,$2,$3) ORDER BY r.version`, [...scope, entry.projection.ref.id])).rows;
  const controlCount = async () => (await audit!.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM lifecycle_operations WHERE action='native_chat_control'`)).rows[0]!.count;
  async function afterJobs(deliveries: Delivery[]) {
    const deadline = Date.now() + 9_000;
    while (Date.now() < deadline) {
      if ((await Promise.all(deliveries.map(job))).every(row => row && row.status !== "pending")) return;
      await delay(25);
    }
    assert.fail("Native derivation jobs did not reach their terminal states");
  }
  async function checkBaseline(baseline: Backup["baseline"]) {
    assert.equal(await controlCount(), 0);
    for (const entry of baseline) {
      assert.equal((await source(entry.delivery))?.document.lifecycle, "active");
      assert.equal((await job(entry.delivery))?.status, "applied");
      const rows = await revisions(entry);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.version, 1);
      assert.equal(rows[0]?.erased, false);
      assert.equal(rows[0]?.source_id, entry.delivery.document.source_id);
    }
  }

  try {
    await mkdir(ledger, { mode: 0o700 });
    await mkdir(correctionLedger, { mode: 0o700 });
    await tools.initialize(liveData);
    cluster = await tools.start(liveData);
    const operator = connectDatabase(cluster.url, schema);
    try {
      await migrateDatabase(operator, schema);
      await operator.query(`CREATE ROLE ${runtimeRole} LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB;
        CREATE ROLE ${auditRole} LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB;
        GRANT USAGE ON SCHEMA ${schema} TO ${runtimeRole}, ${auditRole};
        GRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO ${runtimeRole}, ${auditRole};
        GRANT INSERT, UPDATE ON ALL TABLES IN SCHEMA ${schema} TO ${runtimeRole};
        GRANT USAGE ON ALL SEQUENCES IN SCHEMA ${schema} TO ${runtimeRole}`);
      for (const [token, grant, actions] of [[native.token, "recovery-writer", ["source.write", "memory.write", "memory.revise"]],
        [native.evidenceToken, "recovery-reader", ["evidence.read"]]] as const) {
        await operator.query(`INSERT INTO grants(token_hash,tenant_id,owner_id,grant_id,agent_id,caller_type,policy_epoch,actions,entities,domains,streams)
          VALUES ($1,$2,$3,$4,$5,'trusted_adapter',1,$6,ARRAY[$7],ARRAY['conversation.input'],ARRAY[]::text[])`,
        [hash(token), ...scope, grant, native.agentId, [...actions], alice.self_subject_id]);
        await operator.query(`INSERT INTO native_chat_registrations(tenant_id,owner_id,grant_id,source_system_id,entity_id)
          VALUES ($1,$2,$3,$4,$5)`, [...scope, grant, native.sourceSystemId, alice.self_subject_id]);
      }
      await operator.query(`INSERT INTO lifecycle_service_clients(token_hash,tenant_id,owner_id,agent_id,actions)
        VALUES ($1,$2,$3,$4,ARRAY['native_chat.control'])`, [hash(native.controlToken), ...scope, native.agentId]);
    } finally { await operator.end(); }
    audit = connectDatabase(roleUrl(auditRole), schema);
    const backup = await exchange<Backup>({ kind: "ready", ...await open() }, "backup");
    if (!backup) return;
    const { baseline } = backup;
    const [main, deleted, revoked, unrelated, delayed] = baseline;
    await checkBaseline(baseline);
    const controlStorage = (await audit.query<{ journal_id: string }>("SELECT journal_id FROM lifecycle_storage WHERE active")).rows[0];
    assert.ok(controlStorage?.journal_id);
    await stopCluster();
    await copyColdCluster(liveData, backupData);
    const manifest = await clusterManifest(backupData);
    cluster = await tools.start(liveData);
    audit = connectDatabase(roleUrl(auditRole), schema);
    const apply = await exchange<Apply>({ kind: "backed-up", ...await open(0), snapshot: manifest }, "apply");
    if (!apply) return;
    const [winner, competitor] = apply.orderedCorrections;
    const pending = [...apply.orderedCorrections, ...apply.controlledCorrections];
    for (const delivery of pending) assert.equal((await job(delivery))?.status, "pending");
    assert.ok((await job(winner))!.sequence < (await job(competitor))!.sequence);
    for (const delivery of apply.unsent) assert.equal(await source(delivery), undefined);
    await close();
    const active = await open();
    await afterJobs(pending);
    assert.equal((await job(winner))?.status, "applied");
    assert.equal((await job(competitor))?.status, "conflict");
    const winningBeforeRestore = await read(main.sessionId, 2);
    assert.equal(winningBeforeRestore.status, 200);
    const revoke = await exchange({ kind: "applied", ...active }, "revoke");
    if (!revoke) return;
    const revokedInput = { control_event_id: "d15-revoke", control_position: "d15-revoke", control_kind: "access_revoked",
      control_generation: 1, source_system_id: native.sourceSystemId, conversation_id: revoked.sessionId };
    const control = await post("/v1/native-chat:control", native.controlToken, revokedInput, { "idempotency-key": "d15-revoke" });
    assert.equal(control.status, 200);
    assert.equal(control.payload.local_enforced, true);
    assert.equal(await controlCount(), 2);
    for (const entry of [deleted, revoked]) assert.equal((await read(entry.sessionId, 2)).status, 404);
    await close();
    const restore = await exchange<Restore>({ kind: "controlled", ...await open(0) }, "restore");
    if (!restore) return;
    const { notDerived } = restore;
    assert.equal((await job(notDerived))?.status, "pending");
    assert.equal((await read(delayed.sessionId, 1)).status, 200);

    await stopCluster();
    const controlJournal = await ControlJournal.load(ledger, controlStorage.journal_id);
    const journalCheckpointSha256 = controlJournalCheckpoint(controlJournal.identity, await controlJournal.intents());
    const nativeCheckpointSha256 = await nativeRecoveryCheckpoint(correctionLedger);
    const retained = (await readdir(correctionLedger, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile());
    assert.ok(retained.length > 0);
    for (const entry of retained) {
      const contents = await readFile(join(entry.parentPath, entry.name), "utf8");
      for (const delivery of [...pending, notDerived]) assert.equal(contents.includes(delivery.document.content.text), false);
      assert.equal(contents.includes(native.token), false);
      assert.equal(contents.includes(native.evidenceToken), false);
    }
    await copyColdCluster(backupData, restoredData);
    assert.deepEqual(await clusterManifest(restoredData), manifest);
    cluster = await tools.start(restoredData);
    audit = connectDatabase(roleUrl(auditRole), schema);
    await checkBaseline(baseline);
    for (const entry of [...pending, notDerived]) assert.equal(await source(entry), undefined);
    await assert.rejects(open());
    await assert.rejects(open(20, { journalCheckpointSha256 }));
    await assert.rejects(open(20, { journalCheckpointSha256, nativeCheckpointSha256: "0".repeat(64) }));
    const restored = await open(20, { journalCheckpointSha256, nativeCheckpointSha256 });
    assert.equal(await controlCount(), 2);
    const recoveryHeaders = { "x-diandi-recovery-checkpoint": nativeCheckpointSha256 };
    const recoveryRequest = { source_system_id: native.sourceSystemId };
    const wanted = await post("/v1/native-chat:recovery-next", native.token, recoveryRequest, recoveryHeaders);
    assert.equal(wanted.status, 200);
    assert.equal(wanted.payload.status, "replay");
    assert.equal(wanted.payload.source_id, winner.document.source_id);
    const wrongProof = await post("/v1/native-chat:recovery-next", native.token, recoveryRequest,
      { "x-diandi-recovery-checkpoint": "0".repeat(64) });
    const foreignOwner = await post("/v1/native-chat:recovery-next", native.token, recoveryRequest,
      { ...recoveryHeaders, "x-diandi-expected-owner": bob.owner_id });
    const readerReplay = await post("/v1/native-chat:recovery-next", native.evidenceToken, recoveryRequest, recoveryHeaders);
    assert.equal(wrongProof.status, 503);
    assert.equal(foreignOwner.status, 404);
    assert.equal(readerReplay.status, 403);
    const replacement = { ...winner.document, content: { text: "更正 偏好 reply-style v1：篡改不得进入" } };
    const altered = await post("/v1/sources:upsert", native.token, replacement, { ...recoveryHeaders, "idempotency-key": winner.key });
    const unordered = await post("/v1/sources:upsert", native.token, competitor.bytes,
      { ...recoveryHeaders, "idempotency-key": competitor.key });
    const unauthorized = await post("/v1/sources:upsert", native.evidenceToken, winner.bytes,
      { ...recoveryHeaders, "idempotency-key": winner.key });
    const ordinary = await post("/v1/sources:upsert", native.token, winner.bytes, { "idempotency-key": winner.key });
    assert.equal(altered.status, 409);
    assert.equal(altered.payload.error?.code, "RECOVERY_INPUT_MISMATCH");
    assert.equal(unordered.status, 409);
    assert.equal(unordered.payload.error?.code, "RECOVERY_INPUT_MISMATCH");
    assert.equal(unauthorized.status, 403);
    assert.equal(ordinary.status, 503);

    async function assertClosed(winnerReplayed = false) {
      for (const [entry, version] of [[main, 1], [main, 2], [unrelated, 1]] as const) {
        const reply = await read(entry.sessionId, version);
        assert.equal(reply.status, 503);
        assert.equal(reply.payload.content, undefined);
      }
      if (winnerReplayed) assert.equal((await source(winner))?.document.lifecycle, "active");
      else assert.equal(await source(winner), undefined);
      assert.equal(await source(competitor), undefined);
    }
    await assertClosed();
    const held = await exchange({ kind: "restored-closed", ...restored, nativeCheckpoint: nativeCheckpointSha256 }, "proof-still-closed");
    if (!held) return;
    await assertClosed();
    const partial = await exchange({ kind: "still-closed" }, "restart-partial");
    if (!partial) return;
    await assertClosed(true);
    await close();
    const partiallyRestored = await open(20, { journalCheckpointSha256, nativeCheckpointSha256 });
    await assertClosed(true);
    const finished = await exchange({ kind: "partial-still-closed", ...partiallyRestored }, "verify-restored");
    if (!finished) return;
    const recovered = await read(main.sessionId, 2);
    assert.equal(recovered.status, 200);
    const { request_id: _recoveredId, server_time: _recoveredTime, ...actual } = recovered.payload;
    const { request_id: _originalId, server_time: _originalTime, ...original } = winningBeforeRestore.payload;
    assert.deepEqual(actual, original);
    const stale = await read(main.sessionId, 1);
    assert.equal(stale.status, 409);
    assert.equal(stale.payload.error?.code, "STALE_REFERENCE");
    assert.equal(stale.payload.content, undefined);
    assert.deepEqual((await revisions(main)).map(row => [row.version, row.source_id, row.erased]),
      [[1, main.delivery.document.source_id, false], [2, winner.document.source_id, false]]);
    assert.deepEqual((await revisions(main))[0]?.document, {});
    assert.equal((await job(winner))?.status, "applied");
    assert.equal((await job(competitor))?.status, "conflict");
    assert.equal((await job(notDerived))?.status, "applied");
    const delayedAfter = await read(delayed.sessionId, 2);
    assert.equal(delayedAfter.status, 200);
    assert.equal(delayedAfter.payload.source_refs[0].id, notDerived.document.source_id);
    assert.equal((await read(delayed.sessionId, 1)).status, 409);
    assert.equal(await controlCount(), 2);
    for (const [entry, lifecycle] of [[deleted, "deleted"], [revoked, "retracted"]] as const) {
      assert.deepEqual((await source(entry.delivery))?.document, { lifecycle });
      assert.ok((await revisions(entry)).every(row => row.erased && JSON.stringify(row.document) === "{}"));
      assert.equal((await read(entry.sessionId, 1)).status, 404);
      assert.equal((await read(entry.sessionId, 2)).status, 404);
    }
    for (const entry of [...apply.controlledCorrections, ...apply.unsent]) {
      const denied = await post("/v1/sources:upsert", native.token, entry.bytes, { "idempotency-key": entry.key });
      assert.equal(denied.status, 410);
      assert.equal(denied.payload.error?.code, "SOURCE_TOMBSTONED");
      assert.equal(await source(entry), undefined);
    }
    assert.equal((await read(unrelated.sessionId, 1)).status, 200);
    await close();
    assert.notEqual(await nativeRecoveryCheckpoint(correctionLedger), nativeCheckpointSha256,
      "Recovery must durably extend the prefix with the formerly pending terminal result");
    await open(20, { journalCheckpointSha256, nativeCheckpointSha256 });
    const pinnedAgain = await read(delayed.sessionId, 2);
    assert.equal(pinnedAgain.status, 200);
    assert.deepEqual(pinnedAgain.payload.ref, delayedAfter.payload.ref);
    assert.deepEqual(pinnedAgain.payload.source_refs, delayedAfter.payload.source_refs);
    assert.equal((await read(main.sessionId, 1)).status, 409);
    process.send!({ kind: "verified" });
  } finally {
    try { await stopCluster(); }
    finally { await rm(root, { recursive: true, force: true }); }
  }
});
