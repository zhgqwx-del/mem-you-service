import assert from "node:assert/strict";
import test from "node:test";
import { planHydrationQuery } from "../../src/hydration-query.ts";
import { startMemoryServer } from "../../src/main.ts";
import { rebuildRetrievalIndex } from "../../src/retrieval-index.ts";
import { digest, environment, importer, productOwner, reader, self, source, streamId, timezone, until } from "./fixture.ts";

type Server = Awaited<ReturnType<typeof startMemoryServer>>;
type Reply = { status: number; body: Record<string, any> };
const scope = { "x-diandi-expected-tenant": productOwner.tenantId, "x-diandi-expected-owner": productOwner.ownerId };
const foreignOwner = "index-other-owner";
const foreignImporter = "index-other-importer";
const issuer = "index-policy-issuer";
const eraser = "index-eraser";
const query = "请查阅 atlas";
const older = "index-atlas-exact";
const newer = "index-atlas-noise";
const foreign = "index-foreign-atlas";

function record(seq: number, id: string, day: number, text: string, version = "1") {
  const base = source(id, `${id}-group`, version === "1" ? "350" : "410");
  return {
    source_id: id,
    source_group_id: base.source_group_id,
    about_entity_id: self,
    source_kind: "external_record",
    mode: "ordered_import",
    authority_kind: "external_committed",
    lifecycle: "active",
    domains: ["hydration"],
    timezone,
    external_record_ref: { system_id: "record-service-fixture", record_id: id, external_version: version },
    upstream_change: { stream_id: streamId, stream_seq: seq, event_id: `${id}-v${version}-event` },
    occurred: { occurred_from: `2026-11-${day}T14:30:00-08:00`, time_precision: "minute", timezone, basis: "external_record" },
    content: { ...base.content, text },
  };
}

function unavailable(result: Reply) {
  assert.equal(result.status, 503, JSON.stringify(result.body));
  assert.equal(result.body.error?.code, "PLANNED_CHANNEL_UNAVAILABLE");
  assert.equal(result.body.canonical_injection, undefined);
  assert.equal(result.body.bundle_id, undefined);
}

test("one verified retrieval generation carries both ranks and preserves authorization after rebuilding", { timeout: 35_000 }, async t => {
  const fixture = await environment(t, { lifecycle: true });
  const database = fixture.database;
  const ledger = fixture.ledger;
  assert.ok(ledger);
  const { tenantId, ownerId } = productOwner;
  await database.query(`INSERT INTO grants (token_hash,tenant_id,owner_id,grant_id,agent_id,caller_type,policy_epoch,actions,entities,domains,streams)
    VALUES ($1,$2,$3,$4,'fixture-agent','trusted_adapter',1,ARRAY['memory.erase','evidence.read'],ARRAY[$5],ARRAY['hydration'],ARRAY[$6]),
    ($7,$2,$8,$9,'fixture-agent','trusted_importer',1,ARRAY['source.write','operation.read'],ARRAY[$5],ARRAY['hydration'],ARRAY[$6])`,
  [digest(eraser), tenantId, ownerId, eraser, self, streamId, digest(foreignImporter), foreignOwner, foreignImporter]);
  await database.query(`INSERT INTO external_streams (tenant_id,owner_id,stream_id,system_id,applied_through_seq,highest_received_seq)
    VALUES ($1,$2,$3,'record-service-fixture',10,10)`, [tenantId, foreignOwner, streamId]);
  await database.query(`INSERT INTO lifecycle_service_clients (token_hash,tenant_id,owner_id,agent_id,actions)
    VALUES ($1,$2,$3,'fixture-agent',ARRAY['access.manage'])`, [digest(issuer), tenantId, ownerId]);

  let memory: Server | undefined;
  async function open(retrievalIndex?: { required?: boolean; expectedGeneration?: string }) {
    assert.equal(memory, undefined);
    memory = await startMemoryServer({ database, port: 0, workerIntervalMs: 15, controlLedgerDirectory: ledger, retrievalIndex });
  }
  async function stop() {
    const service = memory;
    memory = undefined;
    await service?.close();
  }
  async function request(route: string, payload?: object, token = reader, key?: string): Promise<Reply> {
    assert.ok(memory);
    const response = await fetch(memory.url + route, {
      method: payload ? "POST" : "GET",
      headers: { ...scope, ...(token === foreignImporter ? { "x-diandi-expected-owner": foreignOwner } : {}),
        authorization: `Bearer ${token}`, ...(payload ? { "content-type": "application/json" } : {}),
        ...(key ? { "idempotency-key": key } : {}) },
      body: payload ? JSON.stringify(payload) : undefined,
      signal: AbortSignal.timeout(3_000),
    });
    const body = await response.json() as Reply["body"];
    assert.equal(body.api_version, "v1");
    assert.ok(body.request_id);
    return { status: response.status, body };
  }
  async function put(document: ReturnType<typeof record>, token = importer) {
    const accepted = await request("/v1/sources:upsert", document, token, document.upstream_change.event_id);
    assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
    const applied = await until(() => request(`/v1/operations/${accepted.body.operation_id}`, undefined, token),
      result => result.body.status !== "accepted");
    assert.equal(applied.body.status, "applied", JSON.stringify(applied.body));
    return applied.body.source_version;
  }
  const prepare = (key: string, text = query) => request("/v1/context:prepare", {
    turn_ref: { session_id: "index-session", turn_id: key },
    purpose: "respond_to_record",
    about_entity_id: self,
    domains: ["hydration"],
    time_basis: "occurred",
    current_input: { text, source_id: "index-current-input" },
    max_items: 8,
    degrade_policy: "require_planned_channels",
  }, reader, key);
  const exact = (id: string, version = 1) => request("/v1/evidence:batchGet", {
    refs: [{ kind: "source", id, version }], projection: "structured",
  });
  const check = (bundleId: string) => request("/v1/bundles:validate", { bundle_ids: [bundleId] });
  const candidates = async () => (await database.query(`SELECT generation_id,owner_id,source_id,source_version::int,
    lexical_text,cardinality(embedding) AS dimensions,canonical_sha256
    FROM retrieval_projection ORDER BY owner_id,source_id`)).rows;

  try {
    assert.deepEqual(planHydrationQuery(query).lexical.map(clue => clue.alternatives), [["atlas"]]);
    await open();
    await put(record(11, older, 19, "ＡＴＬＡＳ"));
    await put(record(12, newer, 20, "atlas extraneous constellation marmot honeycomb translucent labyrinth"));
    await put(record(11, foreign, 21, "atlas"), foreignImporter);
    const legacy = await prepare("legacy");
    assert.equal(legacy.status, 200);
    assert.deepEqual(legacy.body.snapshot.dependencies,
      [{ kind: "source", id: newer, version: 1 }, { kind: "source", id: older, version: 1 }]);
    await stop();

    await open({ required: true });
    unavailable(await prepare("unpublished"));
    assert.equal((await exact(older)).body.results[0].status, "ok");
    assert.equal((await exact(foreign)).body.results[0].status, "NOT_FOUND_OR_NOT_VISIBLE");
    await assert.rejects(rebuildRetrievalIndex(database, ledger));
    unavailable(await prepare("still-unpublished"));
    await stop();

    const first = await rebuildRetrievalIndex(database, ledger);
    assert.equal(first.projectedRows, 3);
    assert.match(first.proofSha256, /^[a-f0-9]{64}$/);
    const firstRows = await candidates();
    assert.equal(firstRows.length, 3);
    assert.ok(firstRows.every(row => row.generation_id === first.generationId && row.dimensions > 0 && /^[a-f0-9]{64}$/.test(row.canonical_sha256)));
    assert.equal(firstRows.find(row => row.source_id === older)?.lexical_text, "atlas");
    assert.equal(firstRows.find(row => row.source_id === foreign)?.owner_id, foreignOwner);

    await open({ required: true, expectedGeneration: first.generationId });
    const bundle = await prepare("ready");
    assert.equal(bundle.status, 200, JSON.stringify(bundle.body));
    assert.deepEqual(bundle.body.freshness.channels, { lexical: "current", vector: "current" });
    // Fullwidth normalization gives both records equal lexical rank. Vector similarity, then time, decides the order.
    assert.deepEqual(bundle.body.snapshot.dependencies,
      [{ kind: "source", id: older, version: 1 }, { kind: "source", id: newer, version: 1 }]);
    assert.ok(bundle.body.items.every((item: { selection_reason: string }) => item.selection_reason === "lexical"));
    assert.doesNotMatch(bundle.body.canonical_injection, /index-foreign-atlas|lexical_text|embedding/);
    assert.equal((await check(bundle.body.bundle_id)).body.results[0].status, "valid");
    const dated = await prepare("hard-date", "请查阅 2026年11月20日 atlas 的饮水");
    assert.equal(dated.status, 200);
    assert.deepEqual(dated.body.snapshot.dependencies, [{ kind: "source", id: newer, version: 1 }]);
    const outOfScope = await prepare("no-lexical-match", "请查阅 museum");
    assert.equal(outOfScope.status, 200);
    assert.deepEqual(outOfScope.body.snapshot.dependencies, []);
    await database.query("DELETE FROM retrieval_projection WHERE generation_id=$1 AND source_id=$2", [first.generationId, older]);
    unavailable(await prepare("missing-active-projection"));
    await stop();

    // A failed insert must leave the durable rebuild marker closed across service startup.
    await database.query(`CREATE FUNCTION fixture_fail_retrieval_rebuild() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fixture rejects projection insert'; END; $$;
      CREATE TRIGGER fixture_fail_retrieval_rebuild BEFORE INSERT ON retrieval_projection
        FOR EACH ROW EXECUTE FUNCTION fixture_fail_retrieval_rebuild()`);
    await assert.rejects(rebuildRetrievalIndex(database, ledger), /fixture rejects projection insert/);
    assert.equal((await database.query("SELECT state FROM index_generation WHERE singleton")).rows[0]?.state, "building");
    await open();
    unavailable(await prepare("building-replay"));
    unavailable(await check(bundle.body.bundle_id));
    assert.equal((await exact(older)).body.results[0].status, "ok");
    await stop();
    await database.query("DROP TRIGGER fixture_fail_retrieval_rebuild ON retrieval_projection");
    await database.query("DROP FUNCTION fixture_fail_retrieval_rebuild()");
    const second = await rebuildRetrievalIndex(database, ledger);
    assert.notEqual(second.generationId, first.generationId);
    assert.equal(second.projectedRows, 3);
    assert.ok((await candidates()).every(row => row.generation_id === second.generationId));

    await open({ expectedGeneration: first.generationId });
    unavailable(await prepare("wrong-generation"));
    await stop();
    await open({ expectedGeneration: second.generationId });
    const rebuilt = await prepare("rebuilt");
    assert.equal(rebuilt.status, 200, JSON.stringify(rebuilt.body));
    assert.equal(rebuilt.body.canonical_injection, bundle.body.canonical_injection);
    assert.equal(rebuilt.body.bundle_hash, bundle.body.bundle_hash);

    assert.equal(await put(record(13, newer, 20, "atlas", "2")), 2);
    const revised = (await candidates()).filter(row => row.source_id === newer);
    assert.equal(revised.length, 1);
    assert.equal(revised[0]?.source_version, 2);
    assert.equal(revised[0]?.generation_id, second.generationId);
    assert.equal((await exact(newer)).body.results[0].status, "STALE_REFERENCE");
    assert.equal((await check(rebuilt.body.bundle_id)).body.results[0].status, "invalidated");
    const corrected = await prepare("corrected");
    assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
    assert.deepEqual(corrected.body.snapshot.dependencies,
      [{ kind: "source", id: newer, version: 2 }, { kind: "source", id: older, version: 1 }]);

    const erased = await request("/v1/forget", {
      mode: "erase",
      reason_code: "user_requested",
      targets: { source_ids: [older] },
    }, eraser, "index-erase");
    assert.equal(erased.status, 200, JSON.stringify(erased.body));
    assert.equal(erased.body.local_enforced, true);
    assert.equal((await candidates()).some(row => row.source_id === older), false);
    assert.equal((await exact(older)).body.results[0].status, "NOT_FOUND_OR_NOT_VISIBLE");
    assert.equal((await check(corrected.body.bundle_id)).body.results[0].status, "invalidated");
    const stale = await prepare("corrected");
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.code, "BUNDLE_INVALIDATED");
    assert.equal(stale.body.canonical_injection, undefined);

    const revoked = await request("/v1/access:apply", { grant_id: reader, expected_policy_epoch: 2, status: "revoked" }, issuer, "index-revoke");
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    const denied = await prepare("revoked");
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.code, "GRANT_REVOKED");
    assert.equal(denied.body.canonical_injection, undefined);
    console.log("DIANDI-016 lexical-vector rebuild exercised in real HTTP: paired generations, rank, closed read, erase, revoke");
  } finally {
    await stop();
  }
});
