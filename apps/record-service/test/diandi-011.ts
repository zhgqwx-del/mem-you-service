import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { environment } from "./fixture.ts";
import { alice, bob } from "./issuer.ts";

type Delivery = {
  key: string;
  document: {
    source_id: string;
    source_group_id: string;
    content: { text: string };
    origin_ref: { source_system_id: string; conversation_id: string; item_id: string; origin_revision: number };
  };
  receipt: { operation_id: string; source_id: string; source_version: number; status: string };
};

async function exchange(message: object) {
  assert.ok(process.send, "Run DIANDI-011 from the adjacent Agent worktree");
  const reply = once(process, "message", { signal: AbortSignal.timeout(35_000) });
  process.send(message);
  return (await reply)[0];
}

test("DIANDI-011 independently audits the native chat write and retry", { timeout: 150_000 }, async t => {
  const native = JSON.parse(process.env.DIANDI_TEST_NATIVE_JSON ?? "") as NonNullable<Parameters<typeof environment>[4]>;
  const fixture = await environment(t, undefined, undefined, undefined, native);
  const tables = ["sources", "source_revisions", "operations", "idempotency_keys", "native_chat_origins",
    "inbox", "external_bindings", "memories", "memory_revisions", "context_bundles"];
  const counts = async () => Promise.all(tables.map(async table =>
    Number((await fixture.memoryAudit.query(`SELECT count(*) FROM ${table}`)).rows[0].count)));
  const initial = await exchange({ kind: "ready", url: fixture.memoryUrl });
  if (initial === "stop") return;
  assert.equal(initial, "offline");
  assert.deepEqual(await counts(), Array(tables.length).fill(0));

  const expected = await exchange({ kind: "empty" });
  if (expected === "stop") return;
  const { key, document, receipt } = expected as Delivery;
  const { source_id, source_group_id, origin_ref } = document;
  const checkPersisted = async () => {
    assert.deepEqual(await counts(), [1, 1, 1, 1, 1, 0, 0, 0, 0, 0]);
    const row = (await fixture.memoryAudit.query(`SELECT s.tenant_id,s.owner_id,s.source_id,s.group_id,s.entity_id,s.kind,
      s.head_version::int,r.version::int,r.operation_id,r.document,o.result,k.request_key
      FROM sources s JOIN source_revisions r USING (tenant_id,owner_id,source_id)
      JOIN operations o USING (operation_id) JOIN idempotency_keys k USING (operation_id)`)).rows[0];
    assert.equal(row.tenant_id, alice.tenant_id);
    assert.equal(row.owner_id, alice.owner_id);
    assert.equal(row.entity_id, alice.self_subject_id);
    assert.equal(row.kind, "user_input");
    assert.equal(row.source_id, source_id);
    assert.equal(row.group_id, source_group_id);
    assert.equal(row.head_version, 1);
    assert.equal(row.version, 1);
    assert.equal(row.operation_id, receipt.operation_id);
    assert.deepEqual(row.document, { lifecycle: "active", ...document });
    assert.equal(row.request_key, key);
    assert.equal(row.result.status, "applied");
    assert.equal(row.result.business_record_status, "not_asserted");
  };
  await checkPersisted();

  const replay = await exchange({ kind: "committed" });
  if (replay === "stop") return;
  assert.equal(replay, "retry");
  await checkPersisted();

  const headers = { "x-diandi-expected-tenant": alice.tenant_id, "x-diandi-expected-owner": alice.owner_id };
  const upsert = (body: object, requestKey: string, scope = headers) =>
    fixture.memory("/v1/sources:upsert", native.token, body, requestKey, scope);
  const wrongOwner = await upsert(document, key, { ...headers, "x-diandi-expected-owner": bob.owner_id });
  assert.equal(wrongOwner.status, 404);
  const unregistered = await upsert({ ...document, origin_ref: { ...origin_ref, source_system_id: "unknown-native-system" } }, "native-unregistered");
  assert.equal(unregistered.status, 404);
  const stolen = await upsert({ ...document, source_id: "fake-native-source", source_group_id: "fake-native-group" }, "native-other-plan");
  assert.equal(stolen.status, 409);
  assert.equal(stolen.body.error.code, "ORIGIN_ALREADY_BOUND");
  const rewritten = await upsert({ ...document, content: { text: "另一段合成内容" } }, "native-rewrite");
  assert.equal(rewritten.status, 409);
  assert.equal(rewritten.body.error.code, "SOURCE_MUTATION_UNSUPPORTED");
  const ref = { kind: "source", id: source_id, version: 1 };
  for (const projection of ["raw", "structured", "safe_excerpt"]) {
    const evidence = await fixture.memory("/v1/evidence:batchGet", native.reader, { refs: [ref], projection });
    assert.equal(evidence.status, 200);
    assert.deepEqual(evidence.body.results, [{ ref, status: "NOT_FOUND_OR_NOT_VISIBLE" }]);
  }
  await checkPersisted();
  process.send!({ kind: "verified" });
});
