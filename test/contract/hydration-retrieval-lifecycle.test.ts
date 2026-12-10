import assert from "node:assert/strict";
import test from "node:test";
import { digest, environment, importer, productOwner, reader, self, source, streamId, timezone, until } from "./fixture.ts";

test("dated Chinese matches and their bundles respect source erasure and grant revocation", async t => {
  const fixture = await environment(t, { lifecycle: true });
  const eraser = "retrieval-fixture-eraser";
  const issuer = "retrieval-fixture-issuer";
  const { tenantId, ownerId } = productOwner;
  const headers = { "x-diandi-expected-tenant": tenantId, "x-diandi-expected-owner": ownerId };
  await fixture.database.query(`INSERT INTO grants (token_hash,tenant_id,owner_id,grant_id,agent_id,caller_type,policy_epoch,actions,entities,domains,streams)
    VALUES ($1,$2,$3,$4,'fixture-agent','trusted_adapter',1,ARRAY['memory.erase','evidence.read'],ARRAY[$5],ARRAY['hydration'],ARRAY[$6])`,
  [digest(eraser), tenantId, ownerId, eraser, self, streamId]);
  await fixture.database.query(`INSERT INTO lifecycle_service_clients (token_hash,tenant_id,owner_id,agent_id,actions)
    VALUES ($1,$2,$3,'fixture-agent',ARRAY['access.manage'])`, [digest(issuer), tenantId, ownerId]);
  const memory = await fixture.start();

  const records = [
    { id: "recall-erased", day: 19, time: "09:00", seq: 11, activity: "爬楼", amount: "355" },
    { id: "recall-same-day", day: 19, time: "13:00", seq: 12, activity: "午饭", amount: "260" },
    { id: "recall-revoked", day: 20, time: "09:00", seq: 13, activity: "爬楼", amount: "415" },
  ];
  for (const { id, day, time, seq, activity, amount } of records) {
    const template = source(id, `${id}-group`, amount);
    const receipt = await memory.put({
      source_id: id, source_group_id: template.source_group_id, about_entity_id: self,
      source_kind: "external_record", mode: "ordered_import", authority_kind: "external_committed", domains: ["hydration"], timezone,
      external_record_ref: { system_id: "record-service-fixture", record_id: id, external_version: "1" },
      upstream_change: { stream_id: streamId, stream_seq: seq, event_id: `${id}-event` },
      occurred: { occurred_from: `2026-11-${day}T${time}:00-08:00`, time_precision: "minute", timezone, basis: "external_record" },
      content: { ...template.content, text: `${activity}后喝了${amount}毫升水` },
    }, `${id}-import`, importer);
    assert.equal(receipt.status, 202, JSON.stringify(receipt.body));
    const applied = await until(() => memory.get(receipt.body.operation_id), result => result.body.status !== "accepted");
    assert.equal(applied.body.status, "applied", JSON.stringify(applied.body));
  }

  const prepare = (day: number, turn: string) => memory.request("/v1/context:prepare", {
    key: turn, headers, body: {
      turn_ref: { session_id: "retrieval-session", turn_id: turn },
      purpose: "respond_to_record", about_entity_id: self, domains: ["hydration"], time_basis: "occurred", max_items: 1,
      current_input: { text: `2026年11月${day}日爬楼后喝了多少水？`, source_id: "retrieval-current-input" },
    },
  });
  const validate = (bundleId: string) => memory.request("/v1/bundles:validate", { headers, body: { bundle_ids: [bundleId] } });

  const beforeErase = await prepare(19, "retrieval-before-erase");
  assert.equal(beforeErase.status, 200, JSON.stringify(beforeErase.body));
  assert.deepEqual(beforeErase.body.items[0]?.source_refs, [{ source_id: "recall-erased", source_version: 1 }]);
  assert.equal((await validate(beforeErase.body.bundle_id)).body.results[0].status, "valid");
  const beforeEraseReplay = await prepare(19, "retrieval-before-erase");
  assert.equal(beforeEraseReplay.status, 200, JSON.stringify(beforeEraseReplay.body));
  assert.equal(beforeEraseReplay.body.bundle_id, beforeErase.body.bundle_id);
  assert.equal(beforeEraseReplay.body.bundle_hash, beforeErase.body.bundle_hash);
  assert.equal(beforeEraseReplay.body.canonical_injection, beforeErase.body.canonical_injection);

  const erased = await memory.request("/v1/forget", {
    key: "retrieval-erase", token: eraser, headers,
    body: { mode: "erase", targets: { source_ids: ["recall-erased"] }, reason_code: "user_requested" },
  });
  assert.equal(erased.status, 200, JSON.stringify(erased.body));
  assert.equal(erased.body.local_enforced, true);
  assert.equal((await validate(beforeErase.body.bundle_id)).body.results[0].status, "invalidated");
  const replay = await prepare(19, "retrieval-before-erase");
  assert.equal(replay.status, 409);
  assert.equal(replay.body.error.code, "BUNDLE_INVALIDATED");
  assert.equal(replay.body.canonical_injection, undefined);
  const afterErase = await prepare(19, "retrieval-after-erase");
  assert.equal(afterErase.status, 200, JSON.stringify(afterErase.body));
  assert.doesNotMatch(afterErase.body.canonical_injection, /recall-erased|355/);
  const erasedEvidence = await memory.evidence([{ kind: "source", id: "recall-erased", version: 1 }]);
  assert.equal(erasedEvidence.body.results[0].status, "NOT_FOUND_OR_NOT_VISIBLE");
  assert.equal(erasedEvidence.body.results[0].content, undefined);

  const beforeRevoke = await prepare(20, "retrieval-before-revoke");
  assert.equal(beforeRevoke.status, 200, JSON.stringify(beforeRevoke.body));
  assert.deepEqual(beforeRevoke.body.items[0]?.source_refs, [{ source_id: "recall-revoked", source_version: 1 }]);
  assert.equal((await validate(beforeRevoke.body.bundle_id)).body.results[0].status, "valid");

  const revoked = await memory.request("/v1/access:apply", {
    key: "retrieval-revoke", token: issuer, headers,
    body: { grant_id: reader, expected_policy_epoch: 2, status: "revoked" },
  });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
  for (const result of [await prepare(20, "retrieval-after-revoke"),
    await prepare(20, "retrieval-before-revoke"), await validate(beforeRevoke.body.bundle_id)]) {
    assert.equal(result.status, 403, JSON.stringify(result.body));
    assert.equal(result.body.error.code, "GRANT_REVOKED");
    assert.equal(result.body.canonical_injection, undefined);
    assert.equal(result.body.items, undefined);
  }
  const retained = await memory.evidence([{ kind: "source", id: "recall-revoked", version: 1 }], {}, eraser);
  assert.equal(retained.body.results[0].status, "ok");
  assert.equal(retained.body.results[0].content.structured.data.value, "415");
});
