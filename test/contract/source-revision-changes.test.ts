import assert from "node:assert/strict";
import test from "node:test";
import { digest, environment, importer, instant, productOwner, reader, self, source, streamId, timezone, until } from "./fixture.ts";

const cleanup = "revision-fixture-cleanup";
const agent = "fixture-agent";
const protectedSession = "revision-protected";
const withoutBundle = "revision-without-bundle";
const unrelatedDomain = "revision-weight-scope";
const unrelatedSession = "unrelated-protected";
const recordId = "revision-record";
const groupId = "revision-group";
const unrelatedId = "unrelated-record";
const scope = { "x-diandi-expected-tenant": productOwner.tenantId, "x-diandi-expected-owner": productOwner.ownerId };

function externalRecord(sequence: number, version: string, amount: string, id = recordId) {
  const group = id === recordId ? groupId : "unrelated-group";
  const { content } = source(id, group, amount);
  return {
    source_id: id, source_group_id: group, about_entity_id: self, source_kind: "external_record",
    mode: "ordered_import", authority_kind: "external_committed", lifecycle: "active", domains: ["hydration"], timezone,
    external_record_ref: { system_id: "record-service-fixture", record_id: id, external_version: version },
    upstream_change: { stream_id: streamId, stream_seq: sequence, event_id: `revision-event-${sequence}` },
    occurred: { occurred_from: instant, time_precision: "minute", timezone, basis: "external_record" },
    content: { ...content, text: "synthetic private record" },
  };
}

test("a real source revision blocks its prior bundle across restart while unrelated and pending consumers keep access", async t => {
  const fixture = await environment(t, { lifecycle: true });
  await fixture.database.query(`UPDATE grants SET actions=array_append(actions, 'consumer.manage'),
    domains=array_append(domains, 'health.weight') WHERE token_hash=$1`, [digest(reader)]);
  await fixture.database.query(`INSERT INTO lifecycle_service_clients (token_hash,tenant_id,owner_id,agent_id,actions)
    VALUES ($1,$2,$3,$4,ARRAY['changes.read','consumer.ack'])`, [digest(cleanup), productOwner.tenantId, productOwner.ownerId, agent]);
  let memory = await fixture.start();
  const feed = (session: string) => memory.request(`/v1/changes?consumer_id=${session}`, { token: cleanup, headers: scope });
  const register = async (session: string, kind = "local_hydration_lifecycle") => {
    const result = await memory.request("/v1/consumers:register", { key: `register-${session}`, headers: scope, body: {
      consumer_id: session, agent_id: agent, session_id: session, capability_profile: kind,
      capabilities: ["before_turn", "before_model_step", "before_response", "clear_context", "invalidate_cache", "change_ack", "persist_tool_receipts"],
      protocol_versions: { memory_api: ["v1"] },
    } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.state, "ACTIVE");
  };
  const apply = async (document: ReturnType<typeof externalRecord>) => {
    const accepted = await memory.put(document, document.upstream_change.event_id, importer);
    assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
    const result = await until(() => memory.get(accepted.body.operation_id, importer), reply => reply.body.status !== "accepted");
    assert.equal(result.body.status, "applied", JSON.stringify(result.body));
    return result.body;
  };
  await apply(externalRecord(11, "old", "300"));
  await apply(externalRecord(12, "unrelated", "725", unrelatedId));
  await register(protectedSession);
  await register(withoutBundle);
  await register(unrelatedDomain, "local_weight_lifecycle");
  await register(unrelatedSession);
  const prepare = (session: string, excludedSource: string) => memory.request("/v1/context:prepare", {
    key: `prepare-${session}`, headers: scope, body: {
      turn_ref: { session_id: session, turn_id: `turn-${session}` }, consumer_id: session,
      purpose: "respond_to_record", about_entity_id: self, domains: ["hydration"],
      current_input: { text: "最近一次饮水记录是多少？", source_id: excludedSource }, time_basis: "recorded_at",
    },
  });
  const prepared = await prepare(protectedSession, unrelatedId);
  assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
  assert.deepEqual(prepared.body.snapshot.dependencies, [{ kind: "source", id: recordId, version: 1 }]);
  const unrelated = await prepare(unrelatedSession, recordId);
  assert.equal(unrelated.status, 200, JSON.stringify(unrelated.body));
  assert.deepEqual(unrelated.body.snapshot.dependencies, [{ kind: "source", id: unrelatedId, version: 1 }]);
  const revision = await apply(externalRecord(13, "new", "450"));
  assert.equal(revision.source_version, 2);
  const withSameSourceRevision = await apply(externalRecord(14, "new", "450"));
  assert.equal(withSameSourceRevision.source_version, 2);
  assert.equal(withSameSourceRevision.visibility_generation, revision.visibility_generation);

  await memory.stop();
  memory = await fixture.start();
  const blocked = await memory.request("/v1/bundles:validate", { headers: scope, body: {
    consumer_id: protectedSession, bundle_ids: [prepared.body.bundle_id],
  } });
  assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
  assert.equal(blocked.body.error.code, "CONSUMER_REVALIDATION_REQUIRED");
  const event = {
    change_seq: 1, event_type: "source_revised", affected_sources: [{ source_id: recordId, source_version: 2 }],
    affected_source_group_ids: [groupId], bundle_ids: [prepared.body.bundle_id], requires_context_reset: true,
    visibility_generation: revision.visibility_generation, policy_epoch: 2,
  };
  assert.deepEqual((await feed(protectedSession)).body.changes, [event]);
  assert.deepEqual((await feed(withoutBundle)).body.changes, []);
  assert.deepEqual((await feed(unrelatedDomain)).body.changes, []);
  assert.deepEqual((await feed(unrelatedSession)).body.changes, []);
  const unaffected = await memory.request("/v1/bundles:validate", { headers: scope, body: {
    consumer_id: unrelatedSession, bundle_ids: [unrelated.body.bundle_id],
  } });
  assert.equal(unaffected.body.results?.[0]?.status, "valid");
  await register(withoutBundle);
  const current = await prepare(withoutBundle, unrelatedId);
  assert.equal(current.status, 200, JSON.stringify(current.body));
  assert.deepEqual(current.body.snapshot.dependencies, [{ kind: "source", id: recordId, version: 2 }]);

  const ack = (key: string, bundleIds: string[]) => memory.request(`/v1/consumers/${protectedSession}:ack`, {
    token: cleanup, headers: scope, key, body: { through_seq: 1, cleared_bundle_ids: bundleIds,
      context_reset_receipt: { host_session_revision: 1, reset_at: new Date().toISOString(), method: "session_terminated" } },
  });
  assert.equal((await ack("revision-incomplete-ack", [])).body.error.code, "CONTEXT_RESET_REQUIRED");
  const acknowledged = await ack("revision-ack", [prepared.body.bundle_id]);
  assert.equal(acknowledged.status, 200, JSON.stringify(acknowledged.body));
  assert.equal(acknowledged.body.last_acked_change_seq, 1);
  assert.deepEqual((await feed(protectedSession)).body.changes, []);
  const old = await memory.request("/v1/bundles:validate", { headers: scope, body: {
    consumer_id: protectedSession, bundle_ids: [prepared.body.bundle_id],
  } });
  assert.equal(old.body.results?.[0]?.status, "invalidated");
});
