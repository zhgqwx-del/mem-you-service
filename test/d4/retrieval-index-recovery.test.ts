import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { connectDatabase, migrateDatabase } from "../../src/db.ts";
import { ControlJournal, controlJournalCheckpoint } from "../../src/lifecycle-journal.ts";
import { startMemoryServer } from "../../src/main.ts";
import { rebuildRetrievalIndex } from "../../src/retrieval-index.ts";
import { digest, until } from "../contract/fixture.ts";
import { clusterManifest, copyColdCluster, postgresTools } from "./postgres-cold-copy.ts";

const schema = "retrieval_restore";
const tenant = "restore-tenant", owner = "restore-owner", self = "restore-self";
const importer = "restore-importer", reader = "restore-reader";
const stream = "restore-records", system = "restore-record-service";
const erased = "restore-atlas-erased", survivor = "restore-atlas-survivor";
const scope = { "x-diandi-expected-tenant": tenant, "x-diandi-expected-owner": owner };

function document(sequence: number, sourceId: string) {
  return {
    source_id: sourceId, source_group_id: `${sourceId}-group`, about_entity_id: self,
    source_kind: "external_record", mode: "ordered_import", authority_kind: "external_committed", lifecycle: "active",
    domains: ["hydration"], timezone: "UTC",
    external_record_ref: { system_id: system, record_id: sourceId, external_version: "1" },
    upstream_change: { stream_id: stream, stream_seq: sequence, event_id: `${sourceId}-event` },
    occurred: { time_precision: "minute", occurred_from: `2026-11-${sequence}T00:00:00Z`, timezone: "UTC", basis: "external_record" },
    content: { text: `atlas ${sourceId}`, structured: { schema_id: "hydration.beverage", schema_version: 1,
      data: { value: "350", unit: "ml", beverage_kind: "water" } } },
  };
}

test("PG cold restore cannot republish an erased source through the rebuilt generation", { timeout: 65_000 }, async () => {
  const tools = await postgresTools();
  const root = await mkdtemp(join(tmpdir(), "diandi-latest-index-restore-"));
  const data = join(root, "primary"), backup = join(root, "backup"), target = join(root, "target");
  const ledger = join(root, "controls");
  let cluster: Awaited<ReturnType<typeof tools.start>> | undefined;
  let database: ReturnType<typeof connectDatabase> | undefined;
  let memory: Awaited<ReturnType<typeof startMemoryServer>> | undefined;

  async function mount(directory: string) {
    assert.equal(cluster, undefined);
    cluster = await tools.start(directory);
    database = connectDatabase(cluster.url, schema);
    return database;
  }
  async function stopMemory() {
    const service = memory;
    memory = undefined;
    await service?.close();
  }
  async function stopCluster() {
    try { await stopMemory(); }
    finally {
      try { await database?.end(); }
      finally {
        database = undefined;
        const running = cluster;
        cluster = undefined;
        await running?.stop();
      }
    }
  }
  async function open(options: Pick<Parameters<typeof startMemoryServer>[0], "retrievalIndex" | "recovery"> = {}) {
    assert.ok(database);
    assert.equal(memory, undefined);
    memory = await startMemoryServer({ database, port: 0, workerIntervalMs: 15, controlLedgerDirectory: ledger, ...options });
  }
  async function request(path: string, body?: object, token = reader, key?: string) {
    assert.ok(memory);
    const res = await fetch(memory.url + path, {
      method: body ? "POST" : "GET",
      headers: { ...scope, authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}),
        ...(key ? { "idempotency-key": key } : {}) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(3_000),
    });
    return { status: res.status, body: await res.json() as Record<string, any> };
  }
  const prepare = (key: string) => request("/v1/context:prepare", {
    purpose: "respond_to_record", turn_ref: { session_id: "restore-index-session", turn_id: key },
    about_entity_id: self, domains: ["hydration"], current_input: { text: "请查阅 atlas", source_id: "restore-current" },
    time_basis: "occurred", degrade_policy: "require_planned_channels",
  }, reader, key);
  const exact = (sourceId: string) => request("/v1/evidence:batchGet", {
    refs: [{ kind: "source", id: sourceId, version: 1 }], projection: "structured",
  });

  try {
    await mkdir(ledger, { mode: 0o700 });
    await tools.initialize(data);
    const original = await mount(data);
    await migrateDatabase(original, schema);
    await original.query(`INSERT INTO grants (token_hash,tenant_id,owner_id,grant_id,agent_id,caller_type,policy_epoch,actions,entities,domains,streams)
      VALUES ($1,$3,$4,$5,'restore-agent','trusted_importer',1,ARRAY['source.write','operation.read'],ARRAY[$7],ARRAY['hydration'],ARRAY[$8]),
      ($2,$3,$4,$6,'restore-agent','trusted_adapter',1,ARRAY['context.read','evidence.read','memory.erase'],ARRAY[$7],ARRAY['hydration'],ARRAY[$8])`,
    [digest(importer), digest(reader), tenant, owner, importer, reader, self, stream]);
    await original.query(`INSERT INTO external_streams (tenant_id,owner_id,stream_id,system_id,applied_through_seq,highest_received_seq)
      VALUES ($1,$2,$3,$4,10,10)`, [tenant, owner, stream, system]);
    await open();
    for (const [sequence, sourceId] of [[11, erased], [12, survivor]] as const) {
      const entry = document(sequence, sourceId);
      const accepted = await request("/v1/sources:upsert", entry, importer, entry.upstream_change.event_id);
      assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
      const settled = await until(() => request(`/v1/operations/${accepted.body.operation_id}`, undefined, importer),
        result => result.body.status !== "accepted");
      assert.equal(settled.body.source_version, 1, JSON.stringify(settled.body));
    }
    await stopMemory();
    const first = await rebuildRetrievalIndex(original, ledger);
    assert.equal(first.projectedRows, 2);
    await stopCluster();
    await copyColdCluster(data, backup);
    const manifest = await clusterManifest(backup);

    await mount(data);
    await open({ retrievalIndex: { expectedGeneration: first.generationId } });
    const retraction = await request("/v1/forget", { mode: "erase", reason_code: "user_requested",
      targets: { source_ids: [erased] } }, reader, "latest-index-erase");
    assert.equal(retraction.status, 200, JSON.stringify(retraction.body));
    assert.equal((await exact(erased)).body.results[0].status, "NOT_FOUND_OR_NOT_VISIBLE");
    await stopCluster();
    const controls = await ControlJournal.load(ledger, undefined, false);
    const entries = await controls.intents();
    assert.equal(entries.length, 1);
    const journalCheckpointSha256 = controlJournalCheckpoint(controls.identity, entries);

    await copyColdCluster(backup, target);
    assert.deepEqual(await clusterManifest(target), manifest);
    const restored = await mount(target);
    const oldRows = await restored.query("SELECT source_id FROM retrieval_projection ORDER BY source_id");
    assert.deepEqual(oldRows.rows, [{ source_id: erased }, { source_id: survivor }]);
    await assert.rejects(open({ recovery: { journalCheckpointSha256: "0".repeat(64) },
      retrievalIndex: { required: true, expectedGeneration: first.generationId } }));
    await open({ recovery: { journalCheckpointSha256 }, retrievalIndex: { required: true, expectedGeneration: first.generationId } });
    const blocked = await prepare("restored-prior-generation");
    assert.equal(blocked.status, 503, JSON.stringify(blocked.body));
    assert.equal(blocked.body.error.code, "PLANNED_CHANNEL_UNAVAILABLE");
    assert.equal(blocked.body.canonical_injection, undefined);
    assert.equal((await exact(erased)).body.results[0].status, "NOT_FOUND_OR_NOT_VISIBLE");
    await stopMemory();

    const rebuilt = await rebuildRetrievalIndex(restored, ledger, { journalCheckpointSha256 });
    assert.notEqual(rebuilt.generationId, first.generationId);
    assert.equal(rebuilt.projectedRows, 1);
    assert.deepEqual((await restored.query("SELECT source_id,generation_id FROM retrieval_projection")).rows,
      [{ source_id: survivor, generation_id: rebuilt.generationId }]);
    await open({ recovery: { journalCheckpointSha256 }, retrievalIndex: { required: true, expectedGeneration: rebuilt.generationId } });
    const ready = await prepare("restored-rebuilt");
    assert.equal(ready.status, 200, JSON.stringify(ready.body));
    assert.deepEqual(ready.body.freshness.channels, { lexical: "current", vector: "current" });
    assert.deepEqual(ready.body.snapshot.dependencies, [{ kind: "source", id: survivor, version: 1 }]);
    assert.equal((await exact(erased)).body.results[0].status, "NOT_FOUND_OR_NOT_VISIBLE");
    console.log(`DIANDI-016 PG cold restore: ${manifest.files} files, old projection blocked, one survivor rebuilt, erased evidence absent`);
  } finally {
    try { await stopCluster(); }
    finally { await rm(root, { recursive: true, force: true }); }
  }
});
