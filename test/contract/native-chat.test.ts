import assert from "node:assert/strict";
import { test } from "node:test";
import { transaction } from "../../src/db.ts";
import { applyLifecycleIntent } from "../../src/lifecycle-operations.ts";
import { adapter, digest, environment, instant, model, productOwner, self, source } from "./fixture.ts";

const writer = "fixture-native-writer";
const unregistered = "fixture-native-unregistered";
const crossOwner = "fixture-native-cross-owner";
const crossSubject = "fixture-native-cross-subject";
const domain = "conversation.input";
const chat = {
  source_id: "native-input-1", source_group_id: "native-group-1", about_entity_id: self,
  source_kind: "user_input", mode: "sync", expected_source_version: 0, caller_revision_key: "native-input-1",
  authority_kind: "user_reported", lifecycle: "active", domains: [domain], timezone: "UTC", recorded_at: instant,
  origin_ref: { source_system_id: "local-chat", conversation_id: "host-session", item_id: "host-item", origin_revision: 1 },
  content: { text: "合成消息只用于校验原文可靠镜像" },
};
const headers = {
  "X-Diandi-Expected-Tenant": productOwner.tenantId, "X-Diandi-Expected-Owner": productOwner.ownerId,
};

type Environment = Awaited<ReturnType<typeof environment>>;
type Service = Awaited<ReturnType<Environment["start"]>>;

async function seedChat(env: Environment) {
  const grants = [
    { grant: writer, owner: productOwner.ownerId, entity: self },
    { grant: unregistered, owner: productOwner.ownerId },
    { grant: crossOwner, owner: "other-chat-owner", entity: self },
    { grant: crossSubject, owner: productOwner.ownerId, entity: "another-self" },
  ];
  for (const { grant, owner, entity } of grants) {
    await env.database.query(`INSERT INTO grants (token_hash,tenant_id,owner_id,grant_id,agent_id,caller_type,
      policy_epoch,actions,entities,domains,streams) VALUES ($1,$2,$3,$4,'fixture-native-agent','trusted_adapter',2,$5,$6,$7,'{}')`,
    [digest(grant), productOwner.tenantId, owner, grant, ["source.write", "operation.read", "evidence.read", "context.read"], [self, "another-self"], [domain]]);
    if (!entity) continue;
    await env.database.query(`INSERT INTO native_chat_registrations (tenant_id,owner_id,grant_id,source_system_id,entity_id)
      VALUES ($1,$2,$3,$4,$5)`, [productOwner.tenantId, owner, grant, chat.origin_ref.source_system_id, entity]);
  }
}

function write(service: Service, body: unknown = chat, key = "chat-request", token = writer) {
  return service.request("/v1/sources:upsert", { body, key, token, headers });
}

function error(response: Awaited<ReturnType<Service["request"]>>, status: number, code: string) {
  assert.equal(response.status, status);
  assert.equal(response.body.error.code, code);
  return response.body.error;
}

test("AC-MEM-ORIGIN-001 only admits registered native chat and hides its evidence", async t => {
  const env = await environment(t);
  await seedChat(env);
  const disabled = await env.start();
  error(await write(disabled), 422, "UNSUPPORTED_CAPABILITY");
  await disabled.stop();

  const service = await env.start({ enableNativeChat: true });
  error(await service.put(chat, "no-scope", writer), 400, "INVALID_ARGUMENT");
  for (const token of [adapter, unregistered, crossOwner]) {
    error(await write(service, chat, "wrong-grant", token), 404, "NOT_FOUND_OR_NOT_VISIBLE");
  }
  error(await write(service, chat, "model-caller", model), 403, "ACTION_NOT_ALLOWED");
  error(await write(service, { ...chat, origin_ref: { ...chat.origin_ref, source_system_id: "spoofed" } }),
    404, "NOT_FOUND_OR_NOT_VISIBLE");
  error(await write(service, { ...chat, about_entity_id: "another-self" }), 404, "NOT_FOUND_OR_NOT_VISIBLE");
  error(await write(service, { ...chat, origin_ref: undefined }), 422, "UNSUPPORTED_CAPABILITY");
  error(await write(service, { ...chat, domains: ["hydration"] }), 422, "UNSUPPORTED_CAPABILITY");
  error(await write(service, { ...chat, authority_kind: "external_committed" }), 403, "AUTHORITY_ESCALATION_DENIED");
  error(await write(service, { ...chat, expected_source_version: 1 }), 403, "SOURCE_WRITE_POLICY_DENIED");
  error(await write(service, { ...chat, origin_ref: { ...chat.origin_ref, origin_revision: 2 } }), 409, "SOURCE_MUTATION_UNSUPPORTED");
  error(await write(service, { ...chat, content: { text: "无效\0原文" } }), 422, "SCHEMA_VALUE_INVALID");
  error(await write(service, { ...chat, recorded_at: undefined }), 422, "SCHEMA_VALUE_INVALID");
  assert.equal(await env.count("source_revisions"), 0);

  const applied = await write(service);
  assert.equal(applied.status, 200);
  assert.equal(applied.body.source_version, 1);
  assert.equal(applied.body.business_record_status, "not_asserted");
  assert.equal((await service.get(applied.body.operation_id, writer)).body.source_id, chat.source_id);
  error(await service.get(applied.body.operation_id, crossOwner), 404, "NOT_FOUND_OR_NOT_VISIBLE");
  error(await write(service, { ...chat, about_entity_id: "another-self", source_id: "another-source" },
    "cross-subject-rebind", crossSubject), 404, "NOT_FOUND_OR_NOT_VISIBLE");
  for (const projection of ["structured", "safe_excerpt", "raw"]) {
    const ref = { kind: "source" as const, id: chat.source_id, version: 1 };
    const result = await service.evidence([ref], { projection }, writer);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.results, [{ ref, status: "NOT_FOUND_OR_NOT_VISIBLE" }]);
  }
  error(await service.request("/v1/context:prepare", {
    token: writer, key: "chat-context", body: {
      turn_ref: { session_id: "host-session", turn_id: "chat-turn" }, purpose: "respond_to_record",
      about_entity_id: self, current_input: { source_id: chat.source_id }, domains: [domain],
    },
  }), 422, "UNSUPPORTED_CAPABILITY");
  const normal = source("hydration-isolated", chat.source_group_id);
  assert.equal((await service.put(normal, "normal-write")).status, 200);
  assert.equal((await service.evidence([{ kind: "source", id: normal.source_id }])).body.results[0].status, "ok");
  error(await service.put({ ...normal, source_id: chat.source_id }, "ordinary-rebind"), 404, "NOT_FOUND_OR_NOT_VISIBLE");
});

test("AC-MEM-ORIGIN-001 atomically binds input identity and replays after a committed response is lost", async t => {
  const env = await environment(t, { lifecycle: true });
  await seedChat(env);
  const rollback = await env.start({ enableNativeChat: true, fault: "beforeSyncCommit" });
  await assert.rejects(write(rollback));
  assert.equal((await rollback.exited).signal, "SIGKILL");
  assert.equal(await env.count("operations"), 0);
  assert.equal((await env.database.query("SELECT 1 FROM native_chat_origins")).rowCount, 0);

  const lost = await env.start({ enableNativeChat: true, fault: "afterSyncCommit" });
  await assert.rejects(write(lost));
  assert.equal((await lost.exited).signal, "SIGKILL");
  const current = await env.start({ enableNativeChat: true });
  const same = await write(current);
  assert.equal(same.status, 200);
  const alternateKey = await write(current, chat, "chat-reconcile");
  assert.equal(alternateKey.status, 200);
  assert.equal(alternateKey.body.operation_id, same.body.operation_id);
  assert.equal(alternateKey.body.write_token, same.body.write_token);
  error(await write(current, { ...chat, content: { text: "替换正文" } }), 409, "IDEMPOTENCY_PAYLOAD_MISMATCH");
  error(await write(current, { ...chat, content: { text: "替换正文" } }, "chat-mutated"), 409, "SOURCE_MUTATION_UNSUPPORTED");
  const conflict = error(await write(current, { ...chat, source_group_id: "other-group" }, "chat-rebound"),
    409, "ORIGIN_ALREADY_BOUND");
  assert.deepEqual(conflict.details, {
    source_id: chat.source_id, source_group_id: chat.source_group_id, source_version: 1, binding_state: "materialized",
  });
  error(await write(current, { ...chat, origin_ref: { ...chat.origin_ref, item_id: "different-item" } }, "source-reused"),
    409, "SOURCE_REVISION_CONFLICT");
  assert.equal(await env.count("operations"), 1);
  assert.equal(await env.count("source_revisions"), 1);
  const [{ source_id, conversation_id, item_id, document }] = (await env.database.query(`
    SELECT b.source_id,b.conversation_id,b.item_id,r.document FROM native_chat_origins b
    JOIN source_revisions r USING (tenant_id,owner_id,source_id)`)).rows;
  assert.deepEqual([source_id, conversation_id, item_id],
    [chat.source_id, chat.origin_ref.conversation_id, chat.origin_ref.item_id]);
  assert.deepEqual(document, chat);

  const controller = "fixture-native-controller";
  await env.database.query(`INSERT INTO lifecycle_service_clients (token_hash,tenant_id,owner_id,agent_id,actions)
    VALUES ($1,$2,$3,'fixture-native-agent',ARRAY['access.manage'])`, [digest(controller), productOwner.tenantId, productOwner.ownerId]);
  const revoked = await current.request("/v1/access:apply", { headers, key: "revoke-chat-writer", token: controller,
    body: { grant_id: writer, expected_policy_epoch: 2, status: "revoked" } });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.status, "revoked");
  error(await write(current), 403, "GRANT_REVOKED");
  await current.stop();
  error(await write(await env.start({ enableNativeChat: true })), 403, "GRANT_REVOKED");
});

test("AC-MEM-ORIGIN-001 legacy retry cannot bypass an existing source tombstone", async t => {
  const env = await environment(t);
  await seedChat(env);
  const service = await env.start({ enableNativeChat: true });
  assert.equal((await write(service)).status, 200);
  // Seed an existing control decision directly since native session erase is outside this HTTP slice.
  await transaction(env.database, client => applyLifecycleIntent(client, {
    tenant_id: productOwner.tenantId, owner_id: productOwner.ownerId, action: "source_erased",
    operationId: "fixture-native-tombstone", actorId: "fixture-native-controller", requestKey: "erase",
    requestHash: digest(chat.source_id), sourceId: chat.source_id, sourceGroupId: chat.source_group_id,
    entityId: self, streamId: "fixture-native-stream", systemId: chat.origin_ref.source_system_id, recordId: chat.origin_ref.item_id,
  }));
  error(await write(service), 409, "SOURCE_TOMBSTONED");
  error(await write(service, { ...chat, source_id: "new-source" }, "new-plan"), 409, "SOURCE_TOMBSTONED");
  assert.equal(await env.count("operations"), 1);
  assert.equal(await env.count("source_revisions"), 1);
});
