import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { connectDatabase, migrateDatabase } from "../../../src/db.ts";
import { ControlJournal, controlJournalCheckpoint } from "../../../src/lifecycle-journal.ts";
import type { RecoveryAdmission } from "../../../src/lifecycle-admission.ts";
import { startMemoryServer } from "../../../src/main.ts";
import { hash } from "../../../src/protocol.ts";
import { fixtureMemoryRoles, fixtureOrderedWorker, placeFixtureMemoryApi } from "../../../test/d4/ordered-worker-fixture.ts";
import { clusterManifest, copyColdCluster, postgresTools } from "../../../test/d4/postgres-cold-copy.ts";
import { alice, bob } from "./issuer.ts";

type Delivery = {
  key: string;
  bytes: string;
  document: { source_id: string; origin_ref: { conversation_id: string } };
  receipt?: { operation_id: string };
};
type Conversation = {
  kind: "deleted" | "access_revoked";
  sessionId: string;
  liveText: string;
  applied: Delivery;
  pending: Delivery;
};

const schema = "native_chat_drill";
const runtimeRole = "native_memory_runtime";
const auditRole = "native_memory_audit";

async function exchange<T>(message: object): Promise<T | "stop"> {
  assert.ok(process.send, "Run the native recovery drill from the adjacent Agent worktree");
  const reply = once(process, "message", { signal: AbortSignal.timeout(38_000) });
  process.send(message);
  return (await reply)[0] as T | "stop";
}

test("DIANDI-012 independently restores and audits PostgreSQL chat controls", { timeout: 170_000 }, async () => {
  await placeFixtureMemoryApi();
  const native = JSON.parse(process.env.DIANDI_TEST_NATIVE_JSON ?? "") as {
    agentId: string; sourceSystemId: string; token: string; controlToken: string;
  };
  const tools = await postgresTools();
  const root = await mkdtemp(join(tmpdir(), "diandi-native-cold-recovery-"));
  const liveData = join(root, "live");
  const backupData = join(root, "backup");
  const recoveredData = join(root, "recovered");
  const ledger = join(root, "authority");
  const scope = [alice.tenant_id, alice.owner_id];
  const scopeHeaders = { "x-diandi-expected-tenant": alice.tenant_id, "x-diandi-expected-owner": alice.owner_id };
  let cluster: Awaited<ReturnType<typeof tools.start>> | undefined;
  let server: Awaited<ReturnType<typeof startMemoryServer>> | undefined;
  let runtime: ReturnType<typeof connectDatabase> | undefined;
  let audit: ReturnType<typeof connectDatabase> | undefined;

  function roleUrl(role: string) {
    const url = new URL(cluster!.url);
    url.username = role;
    return url.href;
  }
  async function open(recovery?: RecoveryAdmission) {
    const connectionString = roleUrl(runtimeRole);
    const pool = connectDatabase(connectionString, schema);
    let listener: Awaited<ReturnType<typeof startMemoryServer>> | undefined;
    try {
      listener = await startMemoryServer({ database: pool, port: 0, workerIntervalMs: 0, enableNativeChat: true,
        controlLedgerDirectory: ledger, recovery, orderedImportWorker: fixtureOrderedWorker(connectionString, schema) });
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
    const listener = server, pool = runtime, reader = audit;
    server = undefined; runtime = undefined; audit = undefined;
    try { await listener?.close(); }
    finally { await Promise.all([pool?.end(), reader?.end()]); }
  }
  function connectAudit() { audit = connectDatabase(roleUrl(auditRole), schema); }
  async function post(path: string, token: string, body: object | string, key?: string, headers = scopeHeaders) {
    const result = await fetch(server!.url + path, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { ...headers, authorization: `Bearer ${token}`, "content-type": "application/json",
        ...(key ? { "idempotency-key": key } : {}) }, signal: AbortSignal.timeout(4_000) });
    return { status: result.status, payload: await result.json() };
  }
  const lookup = async (sourceId: string) => (await audit!.query(`SELECT r.document,r.operation_id
    FROM source_revisions r WHERE (tenant_id,owner_id,source_id)=($1,$2,$3)`, [...scope, sourceId])).rows;
  async function assertBeforeControls(cases: Conversation[]) {
    for (const entry of cases) {
      const doc = await lookup(entry.applied.document.source_id);
      assert.equal(doc.length, 1);
      assert.equal(doc[0].document.content.text, entry.liveText);
      assert.equal(doc[0].operation_id, entry.applied.receipt?.operation_id);
      assert.deepEqual(await lookup(entry.pending.document.source_id), []);
    }
    assert.equal((await audit!.query("SELECT count(*)::int AS total FROM native_chat_gates")).rows[0].total, 0);
  }
  async function assertControls(cases: Conversation[]) {
    const gates = (await audit!.query(`SELECT conversation_id,control_kind,control_generation::int AS control_generation
      FROM native_chat_gates WHERE (tenant_id,owner_id,source_system_id)=($1,$2,$3)`, [...scope, native.sourceSystemId])).rows;
    assert.equal(gates.length, 2);
    for (const entry of cases) {
      assert.deepEqual(gates.find(gate => gate.conversation_id === entry.sessionId), {
        conversation_id: entry.sessionId, control_kind: entry.kind, control_generation: entry.kind === "deleted" ? 2 : 1,
      });
      assert.deepEqual(await lookup(entry.applied.document.source_id), [{
        document: { lifecycle: entry.kind === "deleted" ? "deleted" : "retracted" }, operation_id: entry.applied.receipt?.operation_id,
      }]);
      const checked = await post("/v1/native-chat:check", native.token,
        { source_system_id: native.sourceSystemId, conversation_id: entry.sessionId });
      assert.equal(checked.status, 200);
      assert.equal(checked.payload.status, "suppressed");
      for (const old of [entry.applied, entry.pending]) {
        const replay = await post("/v1/sources:upsert", native.token, old.bytes, old.key);
        assert.equal(replay.status, 410);
        assert.equal(replay.payload.error.code, "SOURCE_TOMBSTONED");
      }
      assert.deepEqual(await lookup(entry.pending.document.source_id), []);
    }
    assert.equal((await audit!.query("SELECT count(*)::int AS total FROM lifecycle_operations WHERE action='native_chat_control'")).rows[0].total, 2);
  }
  async function assertUnaffected(delivery: Delivery) {
    const rows = await lookup(delivery.document.source_id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].document.lifecycle, "active");
    assert.equal(rows[0].operation_id, delivery.receipt?.operation_id);
  }

  try {
    await mkdir(ledger, { mode: 0o700 });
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
      await operator.query(`INSERT INTO grants(token_hash,tenant_id,owner_id,grant_id,agent_id,caller_type,policy_epoch,actions,entities,domains,streams)
        VALUES ($1,$2,$3,'native-drill-writer',$4,'trusted_adapter',1,ARRAY['source.write'],ARRAY[$5],ARRAY['conversation.input'],ARRAY[]::text[])`,
      [hash(native.token), ...scope, native.agentId, alice.self_subject_id]);
      await operator.query(`INSERT INTO native_chat_registrations(tenant_id,owner_id,grant_id,source_system_id,entity_id)
        VALUES ($1,$2,'native-drill-writer',$3,$4)`, [...scope, native.sourceSystemId, alice.self_subject_id]);
      await operator.query(`INSERT INTO lifecycle_service_clients(token_hash,tenant_id,owner_id,agent_id,actions)
        VALUES ($1,$2,$3,$4,ARRAY['native_chat.control'])`, [hash(native.controlToken), ...scope, native.agentId]);
    } finally { await operator.end(); }
    connectAudit();
    await assert.rejects(audit!.query("UPDATE grants SET revoked=true"), { code: "42501" });
    const setup = await exchange<{ kind: string; cases: Conversation[] }>({ kind: "ready", ...await open() });
    if (setup === "stop") return;
    assert.equal(setup.kind, "backup");
    const { cases } = setup;
    assert.deepEqual(cases.map(entry => entry.kind), ["deleted", "access_revoked"]);
    await assertBeforeControls(cases);
    const storage = (await audit!.query("SELECT journal_id FROM lifecycle_storage WHERE active")).rows[0];
    assert.ok(storage?.journal_id);
    await close();
    await cluster.stop();
    await copyColdCluster(liveData, backupData);
    const manifest = await clusterManifest(backupData);
    cluster = await tools.start(liveData);
    connectAudit();
    const proveOpen = await exchange<{ kind: string }>({ kind: "backed-up", ...await open(), snapshot: manifest });
    if (proveOpen === "stop") return;
    assert.equal(proveOpen.kind, "prove-open");
    await assertBeforeControls(cases);
    const revoke = await exchange<{ kind: string }>({ kind: "still-open" });
    if (revoke === "stop") return;
    assert.equal(revoke.kind, "revoke");

    const revoked = cases.find(entry => entry.kind === "access_revoked")!;
    const revocation = { control_event_id: "native-drill-revoke", control_position: "native-drill-position",
      control_kind: "access_revoked", control_generation: 1, source_system_id: native.sourceSystemId, conversation_id: revoked.sessionId };
    const wrongOwner = await post("/v1/native-chat:control", native.controlToken, revocation, revocation.control_event_id,
      { ...scopeHeaders, "x-diandi-expected-owner": bob.owner_id });
    assert.equal(wrongOwner.status, 404);
    const revokedReceipt = await post("/v1/native-chat:control", native.controlToken, revocation, revocation.control_event_id);
    assert.equal(revokedReceipt.status, 200);
    assert.equal(revokedReceipt.payload.local_enforced, true);
    assert.equal(revokedReceipt.payload.control_generation, 1);
    await assertControls(cases);
    const command = await exchange<{ kind: string; unaffected: Delivery }>({ kind: "controlled" });
    if (command === "stop") return;
    assert.equal(command.kind, "restore");
    await assertUnaffected(command.unaffected);
    const authority = await ControlJournal.load(ledger, storage.journal_id);
    const entries = await authority.intents();
    assert.equal(entries.length, 2);
    const afterControls = controlJournalCheckpoint(authority.identity, entries);
    await close();
    await cluster.stop();

    await copyColdCluster(backupData, recoveredData);
    assert.deepEqual(await clusterManifest(recoveredData), manifest);
    cluster = await tools.start(recoveredData);
    connectAudit();
    await assertBeforeControls(cases);
    assert.deepEqual(await lookup(command.unaffected.document.source_id), []);
    await assert.rejects(open({}), { code: "LIFECYCLE_RECOVERY_UNAVAILABLE" });
    await assert.rejects(open({ journalCheckpointSha256: "0".repeat(64) }), { code: "LIFECYCLE_RECOVERY_UNAVAILABLE" });
    await assertBeforeControls(cases);

    const recovered = await open({ journalCheckpointSha256: afterControls });
    await assertControls(cases);
    const replay = await post("/v1/native-chat:control", native.controlToken, revocation, revocation.control_event_id);
    assert.equal(replay.payload.operation_id, revokedReceipt.payload.operation_id);
    const restored = await exchange<{ kind: string; unaffected: Delivery }>({ kind: "restored", ...recovered });
    if (restored === "stop") return;
    assert.equal(restored.kind, "verify-restored");
    await assertUnaffected(restored.unaffected);
    await assertControls(cases);
    process.send!({ kind: "verified" });
  } finally {
    try { await close(); }
    finally {
      await cluster?.stop();
      await rm(root, { recursive: true, force: true });
    }
  }
});
