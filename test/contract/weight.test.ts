import assert from "node:assert/strict";
import test from "node:test";
import { digest, environment, importer, instant, productOwner, reader, self, streamId, timezone, until } from "./fixture.ts";

const weightDomain = "health.weight";
const weightReader = "weight-reader";
const weightEvidence = "weight-evidence";
const mixedReader = "mixed-record-reader";
const issuer = "weight-issuer";
const cleanup = "weight-cleanup";
const agent = "fixture-agent";
const scope = { "x-diandi-expected-tenant": productOwner.tenantId, "x-diandi-expected-owner": productOwner.ownerId };

function weight(sourceId: string, seq: number, version: string, value: string, occurred = instant) {
  return {
    source_id: sourceId, source_group_id: `${sourceId}-group`, about_entity_id: self,
    source_kind: "external_record", mode: "ordered_import", authority_kind: "external_committed",
    domains: [weightDomain], timezone, recorded_at: occurred,
    occurred: { occurred_from: occurred, time_precision: "minute", timezone, basis: "external_record" },
    content: { structured: { schema_id: weightDomain, schema_version: 1,
      data: { value, unit: "kg", measurement_method: "user_reported" } } },
    external_record_ref: { system_id: "record-service-fixture", record_id: `${sourceId}-record`, external_version: version },
    upstream_change: { stream_id: streamId, stream_seq: seq, event_id: `event-${seq}` },
  };
}

function drink(original: ReturnType<typeof weight>) {
  return { ...original, domains: ["hydration"], content: { structured: {
    schema_id: "hydration.beverage", schema_version: 1, data: { value: "300", unit: "ml", beverage_kind: "water" },
  } } };
}

async function registerWeightGrants(fixture: Awaited<ReturnType<typeof environment>>) {
  await fixture.database.query("UPDATE grants SET domains=array_append(domains, $2) WHERE token_hash=$1", [digest(importer), weightDomain]);
  for (const [token, actions, domains] of [
    [weightReader, ["context.read", "consumer.manage"], [weightDomain]],
    [weightEvidence, ["evidence.read", "context.read"], [weightDomain]],
    [mixedReader, ["context.read", "consumer.manage"], ["hydration", weightDomain]],
  ] as const) {
    await fixture.database.query(`INSERT INTO grants (token_hash,tenant_id,owner_id,grant_id,agent_id,caller_type,policy_epoch,actions,entities,domains,streams)
      VALUES ($1,$2,$3,$4,$5,'trusted_adapter',1,$6,$7,$8,$9)`,
    [digest(token), productOwner.tenantId, productOwner.ownerId, token, agent, actions, [self], domains, [streamId]]);
  }
  for (const [token, actions] of [[issuer, ["access.manage"]], [cleanup, ["changes.read", "consumer.ack"]]] as const) {
    await fixture.database.query(`INSERT INTO lifecycle_service_clients (token_hash,tenant_id,owner_id,agent_id,actions)
      VALUES ($1,$2,$3,$4,$5)`, [digest(token), productOwner.tenantId, productOwner.ownerId, agent, actions]);
  }
}

test("DIANDI-010 targets a corrected weight source without crossing domain or lifecycle boundaries", async t => {
  const fixture = await environment(t, { lifecycle: true });
  await registerWeightGrants(fixture);
  const service = await fixture.start();
  async function importRecord(document: ReturnType<typeof weight> | ReturnType<typeof drink>) {
    const result = await service.put(document, document.upstream_change.event_id, importer);
    assert.equal(result.status, 202, JSON.stringify(result.body));
    return (await until(() => service.get(result.body.operation_id, importer), value => value.body.status !== "accepted")).body;
  }
  function register(session: string, profile = "local_weight_lifecycle", token = weightReader) {
    return service.request("/v1/consumers:register", { key: `${session}-${profile}`, headers: scope, token, body: {
      consumer_id: session, session_id: session, agent_id: agent, capability_profile: profile,
      capabilities: ["before_turn", "before_model_step", "before_response", "clear_context", "invalidate_cache", "change_ack", "persist_tool_receipts"],
      lease_seconds: 120, protocol_versions: { memory_api: ["v1"] },
    } });
  }
  function prepare(session: string, sourceVersion: number, options: { currentSource?: string; timeout?: boolean; token?: string; omitBarrier?: boolean } = {}) {
    return service.request("/v1/context:prepare", { key: `${session}-${sourceVersion}`, headers: scope, token: options.token ?? weightReader, body: {
      turn_ref: { session_id: session, turn_id: `${session}-recall` }, consumer_id: session, purpose: "respond_to_record",
      about_entity_id: self, domains: [weightDomain], current_input: { text: "查询指定体重", source_id: options.currentSource },
      time_basis: "occurred", max_items: 1, reference_source: { source_id: "weight-target", source_version: sourceVersion },
      ...(options.omitBarrier ? {} : { read_after: { required_sources: [{ source_id: "weight-target", source_version: sourceVersion }] } }),
      ...(options.timeout ? { deadline_ms: 100 } : {}),
    } });
  }
  const validate = (consumerId: string, bundleId: string) => service.request("/v1/bundles:validate", {
    headers: scope, token: weightReader, body: { bundle_ids: [bundleId], consumer_id: consumerId },
  });

  assert.equal((await importRecord(weight("weight-target", 11, "1", "65"))).source_version, 1);
  assert.equal((await importRecord(weight("newer-weight", 12, "1", "66", "2026-11-26T14:30:00-08:00"))).status, "applied");
  assert.equal((await importRecord(drink(weight("drink-distractor", 13, "1", "300")))).status, "applied");
  assert.equal((await register("wrong-profile", "local_hydration_lifecycle")).status, 404);
  assert.equal((await register("mixed-hydration", "local_hydration_lifecycle", mixedReader)).status, 200);
  const wrongConsumer = await prepare("mixed-hydration", 1, { token: mixedReader });
  assert.equal(wrongConsumer.status, 403);
  assert.equal(wrongConsumer.body.error.code, "CONSUMER_BINDING_MISMATCH");
  assert.equal(wrongConsumer.body.canonical_injection, undefined);
  const mixedHydration = await service.request("/v1/context:prepare", { key: "mixed-drink", headers: scope, token: mixedReader, body: {
    turn_ref: { session_id: "mixed-hydration", turn_id: "drink-recall" }, consumer_id: "mixed-hydration", purpose: "respond_to_record",
    about_entity_id: self, domains: ["hydration"], current_input: { text: "查询我的饮水" }, time_basis: "recorded_at",
  } });
  assert.equal(mixedHydration.status, 200, JSON.stringify(mixedHydration.body));
  assert.deepEqual(mixedHydration.body.items.map((item: { source_refs: unknown }) => item.source_refs),
    [[{ source_id: "drink-distractor", source_version: 1 }]]);
  assert.equal((await register("before-correction")).status, 200);
  assert.equal((await register("after-correction")).status, 200);
  const original = await prepare("before-correction", 1);
  assert.equal(original.status, 200, JSON.stringify(original.body));
  assert.deepEqual(original.body.items.map((item: { source_refs: unknown }) => item.source_refs), [[{ source_id: "weight-target", source_version: 1 }]]);
  assert.equal(original.body.items[0].content.structured.data.value, "65");
  assert.equal((await validate("before-correction", original.body.bundle_id)).body.results[0].status, "valid");
  assert.equal((await prepare("wrong-grant", 1, { token: reader })).status, 404);
  assert.equal((await service.evidence([{ kind: "source", id: "weight-target", version: 1 }])).body.results[0].status, "NOT_FOUND_OR_NOT_VISIBLE");
  assert.equal((await service.evidence([{ kind: "source", id: "drink-distractor", version: 1 }], {}, weightEvidence)).body.results[0].status, "NOT_FOUND_OR_NOT_VISIBLE");
  assert.equal((await prepare("after-correction", 2, { timeout: true })).body.error.code, "FRESHNESS_TIMEOUT");

  const correction = await importRecord(weight("weight-target", 14, "2", "64.5"));
  assert.equal(correction.source_version, 2);
  const pendingCleanup = await validate("before-correction", original.body.bundle_id);
  assert.equal(pendingCleanup.status, 409);
  assert.equal(pendingCleanup.body.error.code, "CONSUMER_REVALIDATION_REQUIRED");
  const revision = await service.request("/v1/changes?consumer_id=before-correction", { headers: scope, token: cleanup });
  assert.equal(revision.status, 200, JSON.stringify(revision.body));
  assert.equal(revision.body.changes.length, 1);
  assert.equal(revision.body.changes[0].event_type, "source_revised");
  assert.deepEqual(revision.body.changes[0].affected_sources, [{ source_id: "weight-target", source_version: 2 }]);
  assert.deepEqual(revision.body.changes[0].bundle_ids, [original.body.bundle_id]);
  const acknowledged = await service.request("/v1/consumers/before-correction:ack", {
    headers: scope, token: cleanup, key: "weight-revision-ack", body: {
      through_seq: revision.body.delivered_through_seq, cleared_bundle_ids: [original.body.bundle_id],
      context_reset_receipt: { host_session_revision: 1, reset_at: new Date().toISOString(), method: "session_terminated" },
    },
  });
  assert.equal(acknowledged.status, 200, JSON.stringify(acknowledged.body));
  assert.equal((await validate("before-correction", original.body.bundle_id)).body.results[0].status, "invalidated");
  const replay = await prepare("before-correction", 1);
  assert.equal(replay.body.error.code, "BUNDLE_INVALIDATED");
  assert.equal(replay.body.canonical_injection, undefined);
  const stale = await prepare("after-correction", 1);
  assert.equal(stale.status, 409, JSON.stringify(stale.body));
  assert.equal(stale.body.error.code, "STALE_REFERENCE");
  assert.equal(stale.body.canonical_injection, undefined);
  const excluded = await prepare("after-correction", 2, { currentSource: "weight-target" });
  assert.equal(excluded.status, 404, JSON.stringify(excluded.body));
  const corrected = await prepare("after-correction", 2);
  assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
  assert.deepEqual(corrected.body.items[0].source_refs, [{ source_id: "weight-target", source_version: 2 }]);
  assert.deepEqual(corrected.body.items[0].content.structured.data, { value: "64.5", unit: "kg", measurement_method: "user_reported" });
  assert.equal(corrected.body.bundle_hash, "sha256:" + digest(corrected.body.canonical_injection));
  assert.doesNotMatch(corrected.body.canonical_injection, /newer-weight|drink-distractor|"65"/);
  const evidence = await service.evidence([{ kind: "source", id: "weight-target", version: 1 }], {}, weightEvidence);
  assert.deepEqual(evidence.body.results[0].current_ref, { kind: "source", id: "weight-target", version: 2 });
  assert.equal(evidence.body.results[0].status, "STALE_REFERENCE");
  assert.equal(evidence.body.results[0].content, undefined);

  const revoked = await service.request("/v1/access:apply", { key: "weight-revoke", headers: scope, token: issuer,
    body: { grant_id: weightReader, expected_policy_epoch: 1, status: "revoked" } });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
  assert.equal((await validate("after-correction", corrected.body.bundle_id)).body.error.code, "GRANT_REVOKED");
  const denied = await prepare("after-correction", 2);
  assert.equal(denied.status, 403);
  assert.equal(denied.body.canonical_injection, undefined);
  const changes = await service.request("/v1/changes?consumer_id=after-correction", { headers: scope, token: cleanup });
  assert.equal(changes.status, 200, JSON.stringify(changes.body));
  assert.equal(changes.body.changes[0].event_type, "grant_revoked");
  assert.deepEqual(changes.body.changes[0].bundle_ids, [corrected.body.bundle_id]);
  assert.equal((await service.evidence([{ kind: "source", id: "drink-distractor", version: 1 }])).body.results[0].status, "ok");
});

test("DIANDI-010 rejects a correction that relabels a bound source as a different domain", async t => {
  const fixture = await environment(t);
  await registerWeightGrants(fixture);
  const service = await fixture.start();
  const saved = await service.put(weight("weight-target", 11, "1", "65"), "initial", importer);
  assert.equal(saved.status, 202);
  await until(() => service.get(saved.body.operation_id, importer), value => value.body.status === "applied");
  const wrong = await service.put(drink(weight("weight-target", 12, "2", "64.5")), "wrong-domain", importer);
  assert.equal(wrong.status, 202);
  const failed = await until(() => service.get(wrong.body.operation_id, importer), value => value.body.status !== "accepted");
  assert.equal(failed.body.status, "failed");
  assert.equal(failed.body.error.code, "IMPORT_EVENT_CONFLICT");
  assert.deepEqual(await fixture.water(), { seq: 11, health: "quarantined" });
  const current = await service.evidence([{ kind: "source", id: "weight-target", version: 1 }], {}, weightEvidence);
  assert.equal(current.body.results[0].content.structured.data.value, "65");
});
