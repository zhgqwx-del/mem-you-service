import assert from "node:assert/strict";
import { test } from "node:test";
import { digest, environment, importer, narrow, otherReader, productOwner, reader, self, streamId, translate, until } from "./fixture.ts";

test("AC-MEM-008 prepares authorized drinking history, preserves replay identity, and invalidates old dependencies", async t => {
  const env = await environment(t);
  const { events } = await env.product();
  const service = await env.start();
  const history = translate(events[0]!);
  const current = translate(events[1]!);
  const prepareInput = {
    turn_ref: { session_id: "session-a", turn_id: "turn-a" },
    purpose: "respond_to_record", about_entity_id: self, domains: ["hydration"], time_basis: "recorded_at",
    current_input: { source_id: current.source_id, source_group_id: current.source_group_id },
  };
  const prepare = (key = "prepare-a", body: unknown = prepareInput, token = reader) =>
    service.request("/v1/context:prepare", { key, body, token });
  const validate = (bundleId: string, token = reader) =>
    service.request("/v1/bundles:validate", { body: { bundle_ids: [bundleId] }, token });
  async function importRecord(document: typeof history, key: string) {
    const receipt = await service.put(document, key, importer);
    assert.equal(receipt.status, 202, JSON.stringify(receipt.body));
    return until(() => service.get(receipt.body.operation_id), value => value.body.status !== "accepted");
  }
  assert.equal((await importRecord(history, "earlier-drink")).body.status, "applied");
  assert.equal((await importRecord(current, "current-drink")).body.status, "applied");

  const prepared = await prepare();
  assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
  assert.equal(prepared.body.result_status, "ready");
  assert.equal(prepared.body.bundle_hash, "sha256:" + digest(prepared.body.canonical_injection));
  assert.deepEqual(JSON.parse(prepared.body.canonical_injection).items, prepared.body.items);
  assert.equal(prepared.body.items.length, 1);
  assert.deepEqual(prepared.body.items[0].source_refs, [{ source_id: history.source_id, source_version: 1 }]);
  assert.ok(!prepared.body.canonical_injection.includes(current.source_id));
  assert.equal((await prepare()).body.bundle_id, prepared.body.bundle_id);
  assert.equal((await prepare("prepare-a", { ...prepareInput, max_items: 1 })).body.error.code, "IDEMPOTENCY_PAYLOAD_MISMATCH");
  assert.equal((await prepare("new-key-for-bound-turn")).body.error.code, "PREPARATION_REVISION_CONFLICT");
  assert.equal((await validate(prepared.body.bundle_id)).body.results[0].status, "valid");

  const other = await prepare("prepare-b", prepareInput, otherReader);
  assert.equal(other.body.result_status, "empty");
  assert.ok(!JSON.stringify(other.body).includes(history.source_id));
  assert.deepEqual((await validate(prepared.body.bundle_id, otherReader)).body.results,
    [{ bundle_id: prepared.body.bundle_id, status: "unavailable" }]);
  const wrongExpectedOwner = { "x-diandi-expected-tenant": productOwner.tenantId, "x-diandi-expected-owner": "another-owner" };
  const misplacedGrant = await service.request("/v1/context:prepare", {
    key: "scope-deputy", body: prepareInput, headers: wrongExpectedOwner,
  });
  assert.equal(misplacedGrant.status, 404);
  assert.equal(misplacedGrant.body.canonical_injection, undefined);
  const misplacedValidation = await service.request("/v1/bundles:validate", {
    body: { bundle_ids: [prepared.body.bundle_id] }, headers: wrongExpectedOwner,
  });
  assert.equal(misplacedValidation.status, 404);
  assert.equal(misplacedValidation.body.results, undefined);
  assert.equal((await prepare("prepare-narrow", prepareInput, narrow)).body.error.code, "NOT_FOUND_OR_NOT_VISIBLE");
  const barrier = await prepare("prepare-pending", {
    ...prepareInput, turn_ref: { ...prepareInput.turn_ref, turn_id: "turn-pending" }, deadline_ms: 100,
    read_after: { external_barriers: [{ stream_id: streamId, through_seq: 13 }] },
  });
  assert.equal(barrier.status, 504);
  assert.equal(barrier.body.error.code, "FRESHNESS_TIMEOUT");
  assert.equal(barrier.body.canonical_injection, undefined);

  const correction = await importRecord({
    ...history,
    external_record_ref: { ...history.external_record_ref!, external_version: "2" },
    upstream_change: { stream_id: streamId, stream_seq: 13, event_id: "drink-correction" },
    content: { structured: { ...history.content.structured, data: { ...history.content.structured.data, value: "245" } } },
  }, "old-drink-corrected");
  assert.equal(correction.body.source_version, 2);
  assert.equal((await validate(prepared.body.bundle_id)).body.results[0].status, "invalidated");
  const replay = await prepare();
  assert.equal(replay.body.error.code, "BUNDLE_INVALIDATED");
  assert.equal(replay.body.canonical_injection, undefined);
  const refreshed = await prepare("prepare-revision-2", { ...prepareInput, preparation_revision: 2 });
  assert.deepEqual(refreshed.body.items[0].source_refs, [{ source_id: history.source_id, source_version: 2 }]);
  assert.equal(refreshed.body.items[0].content.structured.data.value, "245");

  await env.database.query("UPDATE context_bundles SET expires_at=clock_timestamp() WHERE bundle_id=$1", [refreshed.body.bundle_id]);
  assert.equal((await validate(refreshed.body.bundle_id)).body.results[0].status, "expired");

  const replayedEvent = await service.put(history, "earlier-drink", importer);
  assert.equal(replayedEvent.status, 200);
  assert.equal(replayedEvent.body.source_version, 1);
  const staleVersionEvent = await importRecord({ ...history,
    upstream_change: { stream_id: streamId, stream_seq: 14, event_id: "new-event-with-old-external-version" },
  }, "later-stale-external-version");
  assert.equal(staleVersionEvent.body.status, "failed");
  assert.equal(staleVersionEvent.body.error.code, "IMPORT_EVENT_CONFLICT");
  assert.deepEqual(await env.water(), { seq: 13, health: "quarantined" });
  const currentEvidence = await service.evidence([{ kind: "source", id: history.source_id, version: 2 }]);
  assert.equal(currentEvidence.body.results[0].content.structured.data.value, "245");
});
