import assert from "node:assert/strict";
import { test } from "node:test";
import { adapter, digest, environment, instant, productOwner, self, source, until } from "./fixture.ts";

const writer = "native-derivation-writer";
const reader = "native-derivation-reader";
const wrongSubject = "native-derivation-wrong-subject";
const unregistered = "native-derivation-unregistered";
const otherOwner = "native-derivation-other-owner";
const controller = "native-derivation-controller";
const agent = "native-derivation-host";
const system = "native-declaration-system";
const conversation = "declaration-conversation";
const domain = "conversation.input";
const headers = { "X-Diandi-Expected-Tenant": productOwner.tenantId, "X-Diandi-Expected-Owner": productOwner.ownerId };
const enabled = { enableNativeChat: true, enableNativeChatDerivation: true };
type Fixture = Awaited<ReturnType<typeof environment>>;
type Service = Awaited<ReturnType<Fixture["start"]>>;

async function seed(env: Fixture) {
  const grants = [
    { token: writer, entity: self, actions: ["source.write", "memory.write", "memory.revise"] },
    { token: reader, entity: self, actions: ["evidence.read"] },
    { token: wrongSubject, entity: "another-self", actions: ["evidence.read"] },
    { token: unregistered, entity: self, actions: ["evidence.read"] },
    { token: otherOwner, entity: self, actions: ["evidence.read"], owner: "another-owner" },
  ];
  for (const grant of grants) {
    const owner = grant.owner ?? productOwner.ownerId;
    await env.database.query(`INSERT INTO grants (token_hash,tenant_id,owner_id,grant_id,agent_id,caller_type,
      policy_epoch,actions,entities,domains,streams) VALUES ($1,$2,$3,$4,$5,'trusted_adapter',2,$6,$7,$8,'{}')`,
    [digest(grant.token), productOwner.tenantId, owner, grant.token, agent, grant.actions, [grant.entity], [domain]]);
    if (grant.token === unregistered) continue;
    await env.database.query(`INSERT INTO native_chat_registrations (tenant_id,owner_id,grant_id,source_system_id,entity_id)
      VALUES ($1,$2,$3,$4,$5)`, [productOwner.tenantId, owner, grant.token, system, grant.entity]);
  }
  await env.database.query(`INSERT INTO lifecycle_service_clients (token_hash,tenant_id,owner_id,agent_id,actions)
    VALUES ($1,$2,$3,$4,ARRAY['access.manage','native_chat.control'])`,
  [digest(controller), productOwner.tenantId, productOwner.ownerId, agent]);
}

const postSource = (service: Service, sourceId: string, text: string, conversationId = conversation, key = "request-" + sourceId) =>
  service.request("/v1/sources:upsert", { token: writer, key, headers, body: {
    source_id: sourceId, source_group_id: "group-" + sourceId, about_entity_id: self, source_kind: "user_input",
    mode: "sync", expected_source_version: 0, caller_revision_key: "native-" + sourceId,
    authority_kind: "user_reported", lifecycle: "active", domains: [domain], timezone: "UTC", recorded_at: instant,
    origin_ref: { source_system_id: system, conversation_id: conversationId, item_id: "item-" + sourceId, origin_revision: 1 },
    content: { text },
  } });

const read = (service: Service, version: number, opts: { conversation?: string; slot?: string; token?: string;
  scope?: Record<string, string> } = {}) =>
  service.request("/v1/native-chat:evidence", { token: opts.token ?? reader, headers: opts.scope ?? headers,
    body: { source_system_id: system, conversation_id: opts.conversation ?? conversation, slot: opts.slot ?? "reply-style", version } });

const jobStatus = async (env: Fixture, id: string) => (await env.database.query(`SELECT status FROM native_chat_derivation_jobs
  WHERE source_id=$1`, [id])).rows[0]?.status as string | undefined;

function expectError(result: Awaited<ReturnType<Service["request"]>>, status: number, code: string) {
  assert.equal(result.status, status);
  assert.equal(result.body.error.code, code);
}

test("native declaration job survives a pre-commit worker crash and stays singular across source replay", async t => {
  const env = await environment(t, { lifecycle: true });
  await seed(env);
  await assert.rejects(env.start({ enableNativeChatDerivation: true }), /derivation requires native chat/);
  const disabled = await env.start({ enableNativeChat: true, interval: 0 });
  const initialText = "记住 偏好 reply-style：简洁";
  assert.equal((await postSource(disabled, "disabled-source", initialText)).status, 200);
  expectError(await read(disabled, 1), 422, "UNSUPPORTED_CAPABILITY");
  await disabled.stop();

  const paused = await env.start({ ...enabled, interval: 0 });
  assert.equal((await postSource(paused, "disabled-source", initialText)).status, 200);
  assert.equal((await postSource(paused, "plain-source", "只是普通聊天。")).status, 200);
  assert.equal((await postSource(paused, "multiline-source", "记住 偏好 reply-style：\n简洁")).status, 200);
  assert.equal((await postSource(paused, "large-source", "记住 偏好 reply-style：" + "长".repeat(54))).status, 200);
  assert.equal((await postSource(paused, "wrong-grammar", "记住 偏好 reply-style v1:简洁")).status, 200);
  const accepted = await postSource(paused, "first-source", initialText);
  assert.equal(accepted.status, 200);
  assert.deepEqual((await env.database.query("SELECT source_id,status FROM native_chat_derivation_jobs")).rows,
    [{ source_id: "first-source", status: "pending" }]);
  expectError(await read(paused, 1), 404, "NOT_FOUND_OR_NOT_VISIBLE");
  await paused.stop();

  const failing = await env.start({ ...enabled, fault: "beforeNativeDerivationCommit" });
  assert.equal((await failing.exited).signal, "SIGKILL");
  assert.equal(await jobStatus(env, "first-source"), "pending");
  assert.equal((await env.database.query("SELECT count(*)::int AS count FROM memory_revisions")).rows[0].count, 0);

  const recovered = await env.start(enabled);
  await until(() => jobStatus(env, "first-source"), status => status === "applied");
  const exact = await read(recovered, 1);
  assert.equal(exact.status, 200);
  assert.equal(exact.body.memory_kind, "explicit_preference");
  assert.deepEqual(exact.body.content, { structured: { schema_id: "conversation.native-declaration", schema_version: 1,
    data: { value: "简洁" } } });
  assert.deepEqual(exact.body.source_refs, [{ kind: "source", id: "first-source", version: 1 }]);
  const replayed = await postSource(recovered, "first-source", initialText, conversation, "new-idempotency-key");
  assert.equal(replayed.body.operation_id, accepted.body.operation_id);
  assert.equal((await env.database.query("SELECT count(*)::int AS count FROM memory_revisions")).rows[0].count, 1);
  assert.equal((await env.database.query("SELECT count(*)::int AS count FROM native_chat_derivation_jobs")).rows[0].count, 1);
});

test("native evidence is exact and correction atomically replaces one authorized slot", async t => {
  const env = await environment(t, { lifecycle: true });
  await seed(env);
  const service = await env.start(enabled);
  const examples = [
    { id: "preference", slot: "reply-style", text: "记住 偏好 reply-style：简洁", kind: "explicit_preference" },
    { id: "assertion", slot: "status", text: "记住 陈述 status:今天完成项目梳理", kind: "fact_evidence" },
    { id: "limit", slot: "tone", text: "记住 约束 tone:语气平实", kind: "explicit_constraint" },
    { id: "todo", slot: "packing", text: "记住 待办 packing:准备行李", kind: "unresolved_item" },
  ];
  for (const entry of examples) {
    assert.equal((await postSource(service, entry.id, entry.text)).status, 200);
    await until(() => jobStatus(env, entry.id), status => status === "applied");
    assert.equal((await read(service, 1, { slot: entry.slot })).body.memory_kind, entry.kind);
  }

  const original = await read(service, 1);
  assert.equal(original.status, 200);
  const memoryId = original.body.ref.id as string;
  expectError(await read(service, 1, { token: writer }), 403, "ACTION_NOT_ALLOWED");
  for (const token of [unregistered, wrongSubject, otherOwner]) expectError(await read(service, 1, { token }), 404, "NOT_FOUND_OR_NOT_VISIBLE");
  expectError(await read(service, 1, { scope: {} }), 400, "INVALID_ARGUMENT");
  expectError(await read(service, 1, { scope: { ...headers, "X-Diandi-Expected-Owner": "spoofed" } }), 404, "NOT_FOUND_OR_NOT_VISIBLE");

  const sourceRead = await service.evidence([{ kind: "source", id: "preference", version: 1 }], { projection: "raw" }, reader);
  assert.deepEqual(sourceRead.body.results, [{ ref: { kind: "source", id: "preference", version: 1 }, status: "NOT_FOUND_OR_NOT_VISIBLE" }]);

  const sameSlot = "duplicate-slot";
  assert.equal((await postSource(service, sameSlot, "记住 偏好 reply-style：插入冲突")).status, 200);
  await until(() => jobStatus(env, sameSlot), status => status === "conflict");
  const wrongKind = "wrong-kind";
  assert.equal((await postSource(service, wrongKind, "更正 陈述 reply-style v1：换成不同种类")).status, 200);
  await until(() => jobStatus(env, wrongKind), status => status === "conflict");

  const hydration = source("foreign-hydration", memoryId);
  assert.equal((await service.put(hydration, "hydrate-fixture")).status, 200);
  const content = hydration.content;
  const supporting = [{ source_id: hydration.source_id, source_version: 1 }];
  expectError(await service.request(`/v1/memories/${memoryId}:revise`, { token: adapter, key: "revise-native-through-hydration",
    body: { expected_memory_version: 1, revision_kind: "correction", replacement: { content, domains: ["hydration"],
      source_refs: supporting }, supporting_source_refs: supporting, reason_code: "user_correction" } }), 404, "NOT_FOUND_OR_NOT_VISIBLE");
  expectError(await service.request("/v1/memories:remember", { token: adapter, key: "remember-through-native-id",
    body: { memory_id: memoryId, expected_memory_version: 0, about_entity_id: self, source_group_id: hydration.source_group_id,
      memory_kind: "fact_evidence", authority_kind: "user_reported", content, domains: ["hydration"], source_refs: supporting } }),
  404, "NOT_FOUND_OR_NOT_VISIBLE");

  const corrections = ["更正 偏好 reply-style v1：详细", "更正 偏好 reply-style v1：只列步骤"];
  assert.deepEqual((await Promise.all(corrections.map((text, i) => postSource(service, `correction-${i}`, text))))
    .map(result => result.status), [200, 200]);
  const attempts = await until(async () => (await env.database.query(`SELECT source_id,status FROM native_chat_derivation_jobs
    WHERE source_id LIKE 'correction-%' ORDER BY source_id`)).rows, rows => rows.length === 2 && rows.every(row => row.status !== "pending"));
  assert.deepEqual(attempts.map(row => row.status).sort(), ["applied", "conflict"]);
  const applied = attempts.find(row => row.status === "applied")!;
  const stale = await read(service, 1);
  expectError(stale, 409, "STALE_REFERENCE");
  assert.deepEqual(stale.body.error.details.current_ref, { kind: "memory", id: memoryId, version: 2 });
  assert.equal(JSON.stringify(stale.body).includes("简洁"), false);
  assert.equal(Object.hasOwn(stale.body, "content"), false);
  const current = await read(service, 2);
  assert.equal(current.status, 200);
  assert.equal(current.body.ref.id, memoryId);
  assert.equal(current.body.content.structured.data.value, applied.source_id === "correction-0" ? "详细" : "只列步骤");
  assert.deepEqual(current.body.source_refs, [{ kind: "source", id: applied.source_id, version: 1 }]);
  const rows = (await env.database.query(`SELECT version::int,source_id,document FROM memory_revisions
    WHERE memory_id=$1 ORDER BY version`, [memoryId])).rows;
  assert.deepEqual(rows[0], { version: 1, source_id: "preference", document: {} });
  assert.equal(rows.length, 2);
});

test("native session control suppresses delayed jobs and clears every published projection", async t => {
  const env = await environment(t, { lifecycle: true });
  await seed(env);
  const initial = await env.start(enabled);
  assert.equal((await postSource(initial, "published", "记住 偏好 reply-style：简洁")).status, 200);
  await until(() => jobStatus(env, "published"), status => status === "applied");
  assert.equal((await postSource(initial, "published-v2", "更正 偏好 reply-style v1：详细")).status, 200);
  await until(() => jobStatus(env, "published-v2"), status => status === "applied");
  assert.equal((await postSource(initial, "preserved", "记住 偏好 reply-style：原应保留", "untouched")).status, 200);
  await until(() => jobStatus(env, "preserved"), status => status === "applied");
  await initial.stop();

  const paused = await env.start({ ...enabled, interval: 0 });
  assert.equal((await postSource(paused, "pending", "更正 偏好 reply-style v2：待发布")).status, 200);
  assert.equal((await postSource(paused, "grant-pending", "记住 偏好 reply-style：授权将撤销", "writer-epoch")).status, 200);
  assert.equal(await jobStatus(env, "pending"), "pending");
  const control = (kind: "access_revoked" | "deleted", version: 1 | 2, target: string) =>
    paused.request("/v1/native-chat:control", { headers, token: controller, key: `control-${kind}-${target}`, body: {
      source_system_id: system, conversation_id: target,
      control_event_id: `control-${kind}-${target}`, control_kind: kind, control_generation: version, control_position: "position-" + version,
    } });
  assert.equal((await control("access_revoked", 1, conversation)).status, 200);
  assert.equal(await jobStatus(env, "pending"), "suppressed");
  expectError(await read(paused, 2), 404, "NOT_FOUND_OR_NOT_VISIBLE");
  assert.equal((await control("deleted", 2, conversation)).status, 200);
  const oldRows = (await env.database.query(`SELECT document FROM memory_revisions
    WHERE source_id IN ('published','published-v2') ORDER BY version`)).rows;
  assert.deepEqual(oldRows, [{ document: {} }, { document: {} }]);

  // Independent grant revocation is also checked when the worker later claims a queued source.
  assert.equal((await paused.request("/v1/access:apply", { headers, token: controller, key: "revoke-writer",
    body: { grant_id: writer, expected_policy_epoch: 2, status: "revoked" } })).status, 200);
  await paused.stop();

  const recovered = await env.start(enabled);
  await until(() => jobStatus(env, "grant-pending"), status => status === "suppressed");
  assert.equal(await jobStatus(env, "pending"), "suppressed");
  assert.equal((await env.database.query("SELECT 1 FROM memory_revisions WHERE source_id='pending'")).rowCount, 0);
  expectError(await read(recovered, 2), 404, "NOT_FOUND_OR_NOT_VISIBLE");
  expectError(await read(recovered, 1, { conversation: "writer-epoch" }), 404, "NOT_FOUND_OR_NOT_VISIBLE");
  assert.equal((await read(recovered, 1, { conversation: "untouched" })).body.content.structured.data.value, "原应保留");
});
