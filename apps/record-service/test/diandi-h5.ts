import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkpoint } from "./diandi-checkpoint.ts";
import { environment, eventually } from "./fixture.ts";
import { alice, drink } from "./issuer.ts";

test("DIANDI-002 Chat H5 routes use the real three-service implementation", { timeout: 30_000 }, async t => {
  const { baseUrl, serviceApiKey, id, version } = JSON.parse(process.env.DIANDI_TEST_AGENT ?? "");
  const origin = new URL(baseUrl);
  assert.equal(origin.origin, baseUrl);
  assert.equal(origin.hostname, "127.0.0.1");
  assert.equal(origin.protocol, "http:");
  const env = await environment(t, { origin: baseUrl, tenantId: alice.tenant_id, apiKey: serviceApiKey, id, version });
  await env.startWorker();

  const directory = await realpath(await mkdtemp(join(tmpdir(), "diandi-h5-http-")));
  await chmod(directory, 0o700);
  const chatConfig = join(directory, "chat.json"), recordConfig = join(directory, "record.json");
  let h5: { url: string; close(): Promise<void> } | undefined;
  t.after(async () => { try { await h5?.close(); } finally { await rm(directory, { recursive: true, force: true }); } });
  await writeFile(chatConfig, JSON.stringify({
    BASE_URL: baseUrl, SERVICE_API_KEY: serviceApiKey, USER_ID: alice.owner_id, AGENT_ID: id, AGENT_VERSION: String(version),
    MODEL_CALL_ACK: "allow-model-calls-v1", REQUEST_TIMEOUT_MS: "5000", OPERATION_TIMEOUT_MS: "20000",
  }), { mode: 0o600 });
  await writeFile(recordConfig, JSON.stringify({ BASE_URL: env.productUrl, USER_TOKEN: env.tokens.a }), { mode: 0o600 });
  const h5Entry = new URL("../../../../agent-service/scripts/ops/chat-h5.mjs", import.meta.url);
  const { createChatH5Server } = await import(h5Entry.href);
  const proxy = await createChatH5Server({ configPath: chatConfig, recordConfigPath: recordConfig, port: 0 }) as NonNullable<typeof h5>;
  h5 = proxy;
  const assertPrivate = (text: string) => {
    assert.ok(!text.includes(serviceApiKey) && !text.includes(env.tokens.a), "A server credential reached the browser");
  };
  const found = await fetch(proxy.url + "/");
  assert.equal(found.status, 200);
  const html = await found.text();
  assert.match(html, /点滴记录/);
  assertPrivate(html);
  assert.equal((await fetch(proxy.url + "/diandi.js")).status, 200);

  async function browser() {
    const response = await fetch(proxy.url + "/api/config");
    assert.equal(response.status, 200);
    const text = await response.text();
    assertPrivate(text);
    const config = JSON.parse(text);
    assert.match(config.recordScope, /^[a-f0-9]{64}$/);
    const call = (method: "GET" | "POST", key: string, body?: object, headers?: Record<string, string>) =>
      fetch(proxy.url + "/api/diandi/drinks/" + key, {
        method, headers: { "x-chat-token": config.csrfToken, ...(body ? { "content-type": "application/json" } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000),
      });
    return { call, recordScope: config.recordScope };
  }
  async function result(response: Response) {
    assert.equal(response.status, 200);
    const text = await response.text();
    assertPrivate(text);
    return JSON.parse(text);
  }
  const active = await browser();
  const refreshed = await browser();
  assert.equal(active.recordScope, refreshed.recordScope);
  const input = { amount: drink.amount, occurred_at: drink.occurred_at, timezone: drink.timezone, requested: false };
  const onlySaveKey = randomUUID();
  assert.equal((await fetch(proxy.url + "/api/diandi/drinks/" + onlySaveKey)).status, 403);
  assert.equal((await active.call("POST", onlySaveKey, input, { origin: "https://untrusted.invalid" })).status, 403);
  assert.equal((await active.call("POST", onlySaveKey, { ...input, owner_id: "someone-else" })).status, 400);
  // The proxy always uses its private signed caller, never an incoming Authorization header.
  const saved = await result(await active.call("POST", onlySaveKey, input, { authorization: "Bearer untrusted" }));
  assert.deepEqual(saved.feedback, { status: "skipped" });
  assert.equal(saved.receipt.status, "committed");
  assert.deepEqual(saved.record, { amount: "300", unit: "ml" });
  assert.deepEqual(await result(await refreshed.call("GET", onlySaveKey)), saved);
  assert.deepEqual(await env.productCounts(), { operations: 1, records: 1, receipts: 1, outbox: 1 });
  assert.equal((await env.record("/v1/drink-feedback/" + onlySaveKey, env.tokens.b)).status, 404);
  await checkpoint({ kind: "saved-only" });

  const feedbackInput = { ...input, requested: true };
  const feedbackKey = randomUUID();
  // The POST actually reaches the H5 proxy. This browser discards the response before reading it.
  const dropped = await active.call("POST", feedbackKey, feedbackInput);
  assert.equal(dropped.status, 200);
  await dropped.body?.cancel();
  const finished = await eventually(async () => {
    const current = await result(await refreshed.call("GET", feedbackKey));
    return current.feedback.status === "completed" ? current : undefined;
  });
  assert.equal(finished.receipt.status, "committed");
  assert.deepEqual(finished.feedback, { status: "completed", text: "已记下 300 毫升水。" });
  assert.deepEqual(await result(await refreshed.call("POST", feedbackKey, feedbackInput)), finished);
  assert.equal((await refreshed.call("POST", feedbackKey, { ...feedbackInput, amount: "301" })).status, 409);

  const brokenKey = randomUUID();
  const broken = await result(await active.call("POST", brokenKey, feedbackInput));
  assert.equal(broken.receipt.status, "committed");
  const failed = await eventually(async () => {
    const current = await result(await refreshed.call("GET", brokenKey));
    return current.feedback.status === "failed" ? current : undefined;
  });
  assert.deepEqual(failed.receipt, broken.receipt);
  assert.deepEqual(failed.record, broken.record);
  assert.deepEqual(await result(await refreshed.call("POST", brokenKey, feedbackInput)), failed);
  const executions = (await env.productAudit.query(
    "SELECT client_operation_id, operation_id, session_id, turn_id FROM record_feedback WHERE requested ORDER BY client_operation_id",
  )).rows;
  assert.equal(executions.length, 2);
  const execution = (key: string, operationId: string) => {
    const bound = executions.find(item => item.client_operation_id === key);
    assert.equal(bound.operation_id, operationId);
    assert.match(bound.session_id, /^sess_/);
    assert.match(bound.turn_id, /^turn_/);
    return { sessionId: bound.session_id, turnId: bound.turn_id };
  };
  const completedTurn = execution(feedbackKey, finished.receipt.operation_id);
  const failedTurn = execution(brokenKey, failed.receipt.operation_id);
  for (const bound of [completedTurn, failedTurn]) await checkpoint({ kind: "session", id: bound.sessionId });
  assert.deepEqual(await env.productCounts(), { operations: 3, records: 3, receipts: 3, outbox: 3 });
  await eventually(async () => (await env.productAudit.query(
    "SELECT count(*)::int AS n FROM record_outbox WHERE applied_at IS NOT NULL",
  )).rows[0].n === 3);
  console.log("DIANDI-002 evidence " + JSON.stringify({
    AC04: { receipt: saved.receipt, amount: saved.record.amount, exactReadback: true, credentialsPrivate: true },
    AC05: { receipt: finished.receipt, failedReceipt: failed.receipt, completedTurn, failedTurn },
    AC06: { firstResponseDiscarded: true, readbackAndExactReplay: true, recordsAfterReplays: 3 },
  }));
});
