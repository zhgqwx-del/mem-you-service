import assert from "node:assert/strict";
import test from "node:test";
import { digest, environment, importer, productOwner, reader, self, streamId, translate, until } from "./fixture.ts";

const erase = "d3-fixture-eraser";
const issuer = "d3-fixture-controller";
const cleanup = "d3-fixture-cleanup";
const foreign = "d3-fixture-foreign-cleanup";
const agent = "fixture-agent";
const session = "d3-session";
const scope = { "x-diandi-expected-tenant": productOwner.tenantId, "x-diandi-expected-owner": productOwner.ownerId };

test("AC-MEM-011 registers, erases, replays control intents and acknowledges through independent cleanup", async t => {
  const fixture = await environment(t, { lifecycle: true });
  await fixture.database.query("UPDATE grants SET actions=array_append(actions, 'consumer.manage') WHERE token_hash=$1", [digest(reader)]);
  await fixture.database.query(`INSERT INTO grants (token_hash,tenant_id,owner_id,grant_id,agent_id,caller_type,policy_epoch,actions,entities,domains,streams)
    VALUES ($1,$2,$3,$4,$5,'trusted_adapter',1,$6,$7,$8,$9)`,
  [digest(erase), productOwner.tenantId, productOwner.ownerId, "erase-operator", agent,
    ["memory.erase", "operation.read", "evidence.read"], [self], ["hydration"], [streamId]]);
  for (const [token, owner, actions] of [
    [issuer, productOwner.ownerId, ["access.manage"]],
    [cleanup, productOwner.ownerId, ["changes.read", "consumer.ack"]],
    [foreign, "another-owner", ["changes.read", "consumer.ack"]],
  ] as const) {
    await fixture.database.query(`INSERT INTO lifecycle_service_clients (token_hash, tenant_id,owner_id,agent_id,actions)
      VALUES ($1,$2,$3,$4,$5)`, [digest(token), productOwner.tenantId, owner, agent, actions]);
  }
  let memory = await fixture.start();
  const { events } = await fixture.product();
  const old = translate(events[0]!);
  const accepted = await memory.put(old, "d3-formal-source", importer);
  assert.equal(accepted.status, 202);
  await until(() => memory.get(accepted.body.operation_id), value => value.body.status === "applied");
  const register = {
    consumer_id: session, agent_id: agent, session_id: session, capability_profile: "local_hydration_lifecycle",
    capabilities: ["before_turn", "before_model_step", "before_response", "clear_context", "invalidate_cache", "change_ack", "persist_tool_receipts"],
    lease_seconds: 120, protocol_versions: { memory_api: ["v1"] },
  };
  const registration = await memory.request("/v1/consumers:register", { body: register, key: "d3-register", headers: scope });
  assert.equal(registration.status, 200, JSON.stringify(registration.body));
  const context = {
    turn_ref: { session_id: session, turn_id: "d3-turn" }, consumer_id: session,
    purpose: "respond_to_record", about_entity_id: self, domains: ["hydration"],
    current_input: { text: "Use recent history." }, time_basis: "recorded_at",
  };
  const prepared = await memory.request("/v1/context:prepare", { body: context, key: "d3-prepare", headers: scope });
  assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
  assert.match(prepared.body.canonical_injection, /300/);
  const eraseBody = { mode: "erase", targets: { source_ids: [old.source_id] }, reason_code: "user_requested" };
  const erased = await memory.request("/v1/forget", { body: eraseBody, token: erase, key: "d3-forget" });
  assert.equal(erased.status, 200, JSON.stringify(erased.body));
  assert.equal(erased.body.local_enforced, true);
  assert.equal(erased.body.external_business_data_deleted, false);
  assert.equal(erased.body.consumer_cleanup.status, "pending");
  const validate = await memory.request("/v1/bundles:validate", {
    body: { bundle_ids: [prepared.body.bundle_id], consumer_id: session }, headers: scope,
  });
  assert.notEqual(validate.body.results?.[0]?.status, "valid");
  const feed = "/v1/changes?consumer_id=" + session;
  assert.notEqual((await memory.request(feed, { token: reader })).status, 200);
  assert.notEqual((await memory.request(feed, { token: foreign, headers: scope })).status, 200);
  await memory.stop();
  memory = await fixture.start();
  const replayed = await memory.request("/v1/forget", { body: eraseBody, token: erase, key: "d3-forget" });
  assert.equal(replayed.body.operation_id, erased.body.operation_id);
  const pending = await memory.request(feed, { token: cleanup, headers: scope });
  assert.equal(pending.status, 200, JSON.stringify(pending.body));
  assert.equal(pending.body.changes[0].event_type, "source_erased");
  assert.deepEqual(pending.body.changes[0].bundle_ids, [prepared.body.bundle_id]);
  assert.doesNotMatch(JSON.stringify(pending.body.changes), /"value":"300"|"content"/);
  const ack = await memory.request(`/v1/consumers/${session}:ack`, { token: cleanup, key: "d3-ack-1", headers: scope,
    body: { through_seq: pending.body.delivered_through_seq, cleared_bundle_ids: [prepared.body.bundle_id],
      context_reset_receipt: { host_session_revision: 1, reset_at: new Date().toISOString(), method: "session_terminated" } } });
  assert.equal(ack.status, 200, JSON.stringify(ack.body));
  const confirmedFeed = await memory.request(feed, { token: cleanup, headers: scope });
  assert.equal(confirmedFeed.status, 200);
  assert.equal(confirmedFeed.body.last_acked_change_seq, pending.body.delivered_through_seq);
  assert.deepEqual(confirmedFeed.body.changes, []);
  const status = await memory.get(erased.body.operation_id, erase);
  assert.equal(status.body.consumer_cleanup.status, "completed");
  const raw = await fixture.database.query(`SELECT document FROM source_revisions WHERE source_id=$1 UNION ALL
    SELECT document FROM inbox WHERE operation_id=$2`, [old.source_id, accepted.body.operation_id]);
  assert.ok(raw.rows.length >= 2);
  for (const row of raw.rows) assert.equal(row.document.content, undefined);
  const next = { ...old, external_record_ref: { ...old.external_record_ref, external_version: "next" },
    upstream_change: { ...old.upstream_change, event_id: "d3-new-old", stream_seq: 12 } };
  const retry = await memory.put(next, "d3-new-old", importer);
  assert.equal(retry.status, 202, JSON.stringify(retry.body));
  const suppressed = await until(() => memory.get(retry.body.operation_id), response => response.body.status === "applied");
  assert.equal(suppressed.body.import_outcome, "policy_suppressed");
  assert.equal(suppressed.body.source_version, undefined);
  assert.deepEqual(await fixture.water(), { seq: 12, health: "healthy" });

  const revocation = { grant_id: reader, expected_policy_epoch: 2, status: "revoked" };
  const revoked = await memory.request("/v1/access:apply", { body: revocation, token: issuer, key: "d3-revoke", headers: scope });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
  assert.equal(revoked.body.policy_epoch, 3);
  assert.equal((await memory.request("/v1/context:prepare", { body: context, key: "d3-prepare", headers: scope })).body.error.code, "GRANT_REVOKED");
  const changes = await memory.request(feed, { token: cleanup, headers: scope });
  assert.equal(changes.status, 200, JSON.stringify(changes.body));
  assert.equal(changes.body.changes[0].event_type, "grant_revoked");
  assert.notEqual((await memory.request("/v1/context:prepare", {
    body: context, key: "d3-cleanup-is-not-a-reader", token: cleanup, headers: scope,
  })).status, 200);
});

test("AC-MEM-012 replays an independent durable erase and revoke after process death before PostgreSQL apply", async t => {
  const fixture = await environment(t, { lifecycle: true });
  await fixture.database.query(`INSERT INTO grants (token_hash,tenant_id,owner_id,grant_id,agent_id,caller_type,policy_epoch,actions,entities,domains,streams)
    VALUES ($1,$2,$3,$4,$5,'trusted_adapter',1,$6,$7,$8,$9)`,
  [digest(erase), productOwner.tenantId, productOwner.ownerId, "erase-operator", agent,
    ["memory.erase", "operation.read", "evidence.read"], [self], ["hydration"], [streamId]]);
  await fixture.database.query(`INSERT INTO lifecycle_service_clients (token_hash, tenant_id,owner_id,agent_id,actions)
    VALUES ($1,$2,$3,$4,$5)`, [digest(issuer), productOwner.tenantId, productOwner.ownerId, agent, ["access.manage"]]);
  const { events } = await fixture.product();
  const input = translate(events[0]!);
  let memory = await fixture.start({ fault: "afterLifecycleIntent" });
  const accepted = await memory.put(input, "d3-original-mirror", importer);
  await until(() => memory.get(accepted.body.operation_id), response => response.body.status === "applied");
  const eraseBody = { mode: "erase", targets: { source_ids: [input.source_id] }, reason_code: "user_requested" };
  await assert.rejects(memory.request("/v1/forget", { token: erase, key: "d3-recover-erase", body: eraseBody }));
  assert.equal((await memory.exited).signal, "SIGKILL");
  const counts = async () => (await fixture.database.query("SELECT count(*)::int AS count FROM lifecycle_operations")).rows[0]!.count;
  assert.equal(await counts(), 0);
  await assert.rejects(fixture.start({ withoutLedger: true }), /Memory exited before startup/);
  memory = await fixture.start({ fault: "afterLifecycleIntent" });
  const evidence = await memory.evidence([{ kind: "source", id: input.source_id }], {}, erase);
  assert.equal(evidence.body.results[0].status, "NOT_FOUND_OR_NOT_VISIBLE");
  const recovered = await memory.request("/v1/forget", { token: erase, key: "d3-recover-erase", body: eraseBody });
  assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
  assert.equal(recovered.body.local_enforced, true);
  assert.equal(recovered.body.purge_status, "completed");
  assert.equal(await counts(), 1);
  const revokeBody = { grant_id: reader, expected_policy_epoch: 2, status: "revoked" };
  await assert.rejects(memory.request("/v1/access:apply", { token: issuer, key: "d3-recover-revoke", body: revokeBody }));
  assert.equal((await memory.exited).signal, "SIGKILL");
  assert.equal(await counts(), 1);
  const prior = (await fixture.database.query("SELECT revoked FROM grants WHERE grant_id=$1", [reader])).rows[0]!;
  assert.equal(prior.revoked, false);
  memory = await fixture.start();
  assert.equal((await memory.evidence([{ kind: "source", id: input.source_id }])).body.error.code, "GRANT_REVOKED");
  const revoked = await memory.request("/v1/access:apply", { token: issuer, key: "d3-recover-revoke", body: revokeBody });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
  assert.equal(revoked.body.policy_epoch, 3);
  assert.equal(await counts(), 2);
});
