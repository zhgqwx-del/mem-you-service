import assert from "node:assert/strict";
import { test } from "node:test";
import { ControlJournal } from "../../src/lifecycle-journal.ts";
import { adapter, digest, environment, instant, model, productOwner, self, source } from "./fixture.ts";

const writer = "fixture-native-writer";
const unregistered = "fixture-native-unregistered";
const crossOwner = "fixture-native-cross-owner";
const crossSubject = "fixture-native-cross-subject";
const controller = "fixture-native-controller";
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
  await env.database.query(`INSERT INTO lifecycle_service_clients (token_hash,tenant_id,owner_id,agent_id,actions)
    VALUES ($1,$2,$3,'fixture-native-agent',ARRAY['access.manage','native_chat.control'])`,
  [digest(controller), productOwner.tenantId, productOwner.ownerId]);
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
  const env = await environment(t, { lifecycle: true });
  await seedChat(env);
  await assert.rejects(env.start({ enableNativeChat: true, withoutLedger: true }), /requires an independent lifecycle control journal/);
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

  const revoked = await current.request("/v1/access:apply", { headers, key: "revoke-chat-writer", token: controller,
    body: { grant_id: writer, expected_policy_epoch: 2, status: "revoked" } });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.status, "revoked");
  error(await write(current), 403, "GRANT_REVOKED");
  await current.stop();
  error(await write(await env.start({ enableNativeChat: true })), 403, "GRANT_REVOKED");
});

test("AC-MEM-ORIGIN-001 legacy retry cannot bypass an existing source tombstone", async t => {
  const env = await environment(t, { lifecycle: true });
  await seedChat(env);
  const service = await env.start({ enableNativeChat: true });
  assert.equal((await write(service)).status, 200);
  // Replay a previously persisted source-level decision through the independent ledger.
  await (await ControlJournal.load(env.ledger!, undefined)).append({
    tenant_id: productOwner.tenantId, owner_id: productOwner.ownerId, action: "source_erased",
    operationId: "fixture-native-tombstone", actorId: "fixture-native-controller", requestKey: "erase",
    requestHash: digest(chat.source_id), sourceId: chat.source_id, sourceGroupId: chat.source_group_id,
    entityId: self, streamId: "fixture-native-stream", systemId: chat.origin_ref.source_system_id, recordId: chat.origin_ref.item_id,
  });
  error(await write(service), 409, "SOURCE_TOMBSTONED");
  error(await write(service, { ...chat, source_id: "new-source" }, "new-plan"), 409, "SOURCE_TOMBSTONED");
  assert.equal(await env.count("operations"), 1);
  assert.equal(await env.count("source_revisions"), 1);
});

const origin = {
  source_system_id: chat.origin_ref.source_system_id, conversation_id: chat.origin_ref.conversation_id,
};
const revokeInput = {
  ...origin, control_event_id: "revoke-chat-conversation", control_kind: "access_revoked", control_generation: 1,
  control_position: "fixture-revoke-position",
};
const deleteInput = {
  ...origin, control_event_id: "delete-chat-conversation", control_kind: "deleted", control_generation: 2,
  control_position: "fixture-delete-position",
};

function submitControl(service: Service, body = revokeInput, token = controller, scope = headers) {
  return service.request("/v1/native-chat:control", { body, token, headers: scope, key: body.control_event_id });
}

function checkGate(service: Service, body = origin, token = writer) {
  return service.request("/v1/native-chat:check", { body, token, headers });
}

function deleted(service: Service, after?: string) {
  return service.request("/v1/native-chat:deleted", {
    body: { source_system_id: origin.source_system_id, after_conversation_id: after }, token: controller, headers,
  });
}

test("AC-MEM-ORIGIN-002 reapplies native ACL control before listening and blocks previously unknown items", async t => {
  const env = await environment(t, { lifecycle: true });
  await seedChat(env);
  const service = await env.start({ enableNativeChat: true, fault: "afterLifecycleIntent" });
  error(await submitControl(service, revokeInput, writer), 403, "ACTION_NOT_ALLOWED");
  error(await submitControl(service, revokeInput, controller, { ...headers, "X-Diandi-Expected-Owner": "owner-spoof" }),
    404, "NOT_FOUND_OR_NOT_VISIBLE");
  error(await submitControl(service, { ...revokeInput, source_system_id: "other-system" }), 404, "NOT_FOUND_OR_NOT_VISIBLE");
  error(await submitControl(service, { ...revokeInput, control_generation: 2 }), 400, "INVALID_ARGUMENT");
  error(await submitControl(service, { ...revokeInput, content: "unexpected" } as typeof revokeInput), 400, "UNKNOWN_FIELD");
  assert.equal((await checkGate(service)).body.status, "active");
  assert.equal((await write(service)).status, 200);

  const keep = {
    ...chat, source_id: "native-keep", source_group_id: "native-keep-group",
    origin_ref: { ...chat.origin_ref, conversation_id: "keep-conversation" },
  };
  assert.equal((await write(service, keep, "keep-request")).status, 200);
  await assert.rejects(submitControl(service));
  assert.equal((await service.exited).signal, "SIGKILL");
  const ledger = await ControlJournal.load(env.ledger!, undefined);
  assert.equal((await ledger.intents()).length, 1);
  assert.equal((await env.database.query("SELECT 1 FROM native_chat_gates")).rowCount, 0);

  const recovered = await env.start({ enableNativeChat: true });
  const revoked = await submitControl(recovered);
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.operation_id, (await ledger.intents())[0]!.operationId);
  assert.equal(revoked.body.control_event_id, revokeInput.control_event_id);
  assert.equal(revoked.body.control_generation, 1);
  assert.equal(revoked.body.local_enforced, true);
  assert.equal((await checkGate(recovered)).body.status, "suppressed");
  assert.equal((await checkGate(recovered, { ...origin, conversation_id: "keep-conversation" })).body.status, "active");
  assert.deepEqual((await deleted(recovered)).body.conversation_ids, []);
  error(await write(recovered), 410, "SOURCE_TOMBSTONED");
  const late = {
    ...chat, source_id: "late-source", source_group_id: "late-group",
    origin_ref: { ...chat.origin_ref, item_id: "previously-unseen-item" },
  };
  error(await write(recovered, late, "late-first-write"), 410, "SOURCE_TOMBSTONED");
  error(await write(recovered, late, "late-alternate-writer", crossSubject), 404, "NOT_FOUND_OR_NOT_VISIBLE");
  error(await write(recovered, { ...late, about_entity_id: "another-self" }, "late-other-registered-writer", crossSubject),
    410, "SOURCE_TOMBSTONED");
  assert.equal(await env.count("source_revisions"), 2);
  const document = async (sourceId: string) => (await env.database.query(
    "SELECT document FROM source_revisions WHERE source_id=$1", [sourceId])).rows[0].document;
  assert.deepEqual(await document(chat.source_id), { lifecycle: "retracted" });
  assert.deepEqual(await document(keep.source_id), keep);

  error(await submitControl(recovered, { ...revokeInput, control_position: "shifted-position" }), 409, "IDEMPOTENCY_PAYLOAD_MISMATCH");
  const removed = await submitControl(recovered, deleteInput);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.control_generation, 2);
  assert.deepEqual(await document(chat.source_id), { lifecycle: "deleted" });
  assert.deepEqual((await deleted(recovered)).body.conversation_ids, [origin.conversation_id]);
  assert.deepEqual((await deleted(recovered, origin.conversation_id)).body.conversation_ids, []);
  assert.equal((await submitControl(recovered)).body.operation_id, revoked.body.operation_id);
  error(await submitControl(recovered, { ...revokeInput, control_event_id: "stale-conversation-event" }),
    409, "SOURCE_CONTROL_GENERATION_STALE");
  assert.equal((await ledger.intents()).length, 2);
  assert.equal((await checkGate(recovered)).body.status, "suppressed");
});

test("AC-MEM-ORIGIN-002 cold hosts can page deleted conversations without crossing owner or source system", async t => {
  const env = await environment(t, { lifecycle: true });
  await seedChat(env);
  const ledger = await ControlJournal.load(env.ledger!, undefined);
  const ids = Array.from({ length: 101 }, (_, index) => "conversation-" + String(index).padStart(3, "0"));
  const records = [
    ...ids.map(conversationId => ({ conversationId, owner: productOwner.ownerId, system: origin.source_system_id })),
    { conversationId: "foreign-owner", owner: "other-chat-owner", system: origin.source_system_id },
    { conversationId: "foreign-system", owner: productOwner.ownerId, system: "another-chat-system" },
  ];
  for (const { conversationId, owner, system } of records) {
    const event = "event-" + conversationId;
    await ledger.append({
      action: "native_chat_control", tenant_id: productOwner.tenantId, owner_id: owner,
      operationId: "operation-" + event, actorId: digest(controller), requestKey: event, requestHash: digest(event),
      sourceSystemId: system, conversationId, controlKind: "deleted", generation: 2, position: event,
    });
  }

  const restored = await env.start({ enableNativeChat: true, interval: 0 });
  const first = await deleted(restored);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.conversation_ids, ids.slice(0, 100));
  assert.equal(first.body.next_after_conversation_id, ids[99]);
  const second = await deleted(restored, first.body.next_after_conversation_id);
  assert.equal(second.status, 200);
  assert.deepEqual(second.body.conversation_ids, ids.slice(100));
  assert.equal(second.body.next_after_conversation_id, undefined);
  assert.equal(await env.count("source_revisions"), 0);
});
