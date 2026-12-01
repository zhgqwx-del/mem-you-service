import assert from "node:assert/strict";
import test from "node:test";
import { createRecordFeedback } from "../src/feedback.ts";
import { fingerprint } from "../src/protocol.ts";
import { checkpoint } from "./diandi-checkpoint.ts";
import { environment, eventually } from "./fixture.ts";
import { alice, drink } from "./issuer.ts";

test("DIANDI-002 real RecordService, Agent and Memory", { timeout: 45_000 }, async t => {
  const env = await environment(t);
  const { baseUrl, serviceApiKey, id, version } = JSON.parse(process.env.DIANDI_TEST_AGENT ?? "");
  const origin = new URL(baseUrl);
  assert.equal(origin.origin, baseUrl);
  assert.equal(origin.hostname, "127.0.0.1");
  assert.equal(origin.protocol, "http:");
  const authorization = "Bearer " + env.tokens.a;
  const agentHeaders = { authorization: "Bearer " + serviceApiKey, "x-user-id": alice.owner_id };
  const agentGet = async (path: string) => {
    const response = await fetch(baseUrl + path, { headers: agentHeaders, signal: AbortSignal.timeout(3_000) });
    assert.equal(response.status, 200);
    return response.json();
  };
  const counts = (n: number) => ({ operations: n, records: n, receipts: n, outbox: n });
  const submissions: { sessionId: string; feedbackKey: string; operationId: string }[] = [];
  const recordAt = (key: string, token = env.tokens.a) =>
    env.record("/v1/record-operations?client_operation_id=" + encodeURIComponent(key), token);
  const open = (key: string, loseTurnResponse = false) => createRecordFeedback({
    database: env.productApi,
    recordOrigin: env.productUrl,
    recordAuth: env.issuer.config,
    agent: { origin: baseUrl, tenantId: alice.tenant_id, apiKey: serviceApiKey, id, version },
    transport: async request => {
      const { origin, pathname } = new URL(request.url);
      if (origin !== baseUrl || request.method !== "POST") return fetch(request);
      const match = /^\/v1\/sessions\/([^/]+)\/turns$/.exec(pathname);
      if (match) {
        const receipt = await recordAt(key);
        assert.equal(receipt.status, 200);
        assert.equal(receipt.body.status, "committed");
        assert.equal((await env.record("/v1/records/" + receipt.body.record_id, env.tokens.a)).status, 200);
        const feedbackKey = request.headers.get("idempotency-key")!;
        assert.match(feedbackKey, /^diandi-feedback-[a-f0-9]{64}$/);
        const body = await request.clone().json();
        assert.equal(body.metadata.diandiFeedbackKey, feedbackKey);
        submissions.push({ sessionId: match[1]!, feedbackKey, operationId: receipt.body.operation_id });
      }
      const response = await fetch(request);
      if (pathname === "/v1/sessions" && response.status === 201) {
        await checkpoint({ kind: "session", id: (await response.clone().json()).id });
      }
      if (match && loseTurnResponse) {
        assert.equal(response.status, 202);
        await response.body?.cancel();
        throw new Error("Fixture discards the accepted turn response");
      }
      return response;
    },
  });
  const savedOnly = await open("save-only").submit(authorization, "save-only", drink);
  assert.deepEqual(savedOnly.feedback, { status: "skipped" });
  assert.equal(savedOnly.receipt.status, "committed");
  assert.deepEqual((await recordAt("save-only")).body, savedOnly.receipt);
  assert.deepEqual((await env.record("/v1/record-operations/" + savedOnly.receipt.operation_id, env.tokens.a)).body, savedOnly.receipt);
  assert.deepEqual((await env.record("/v1/records/" + savedOnly.receipt.record_id, env.tokens.a)).body, savedOnly.record);
  assert.deepEqual({ ...savedOnly.record, record_id: null }, {
    record_id: null, record_version: 1, amount: "300", unit: "ml", beverage_kind: "water",
    occurred_at: drink.occurred_at, timezone: drink.timezone,
  });
  assert.deepEqual(await open("save-only").read(authorization, "save-only"), savedOnly);
  assert.deepEqual(await env.productCounts(), counts(1));
  assert.deepEqual((await agentGet("/v1/sessions")).data, []);
  assert.equal(submissions.length, 0);
  await checkpoint({ kind: "saved-only" });

  const workerWasBlocked = await env.startWorker();
  await eventually(async () => (await env.productAudit.query(
    "SELECT applied_at FROM record_outbox WHERE record_id=$1 AND applied_at IS NOT NULL", [savedOnly.receipt.record_id],
  )).rows[0]);
  await env.stopMemory();
  const key = "explicit-feedback";
  const writer = open(key, true);
  const results = await Promise.all([writer.submit(authorization, key, drink, true), open(key, true).submit(authorization, key, drink, true)]);
  assert.deepEqual(results[0].receipt, results[1].receipt);
  const initial = results[0];
  assert.equal(initial.receipt.status, "committed");
  const completed = await eventually(async () => {
    const result = await open(key).read(authorization, key);
    return result.feedback.status === "completed" ? result : undefined;
  });
  assert.equal(completed.receipt.record_id, initial.receipt.record_id);
  assert.deepEqual(completed.receipt, initial.receipt);
  assert.deepEqual((await recordAt(key)).body, initial.receipt);
  assert.deepEqual((await env.record("/v1/records/" + initial.receipt.record_id, env.tokens.a)).body, initial.record);
  assert.deepEqual(await open(key).submit(authorization, key, drink, true), completed);
  await assert.rejects(open(key).submit(authorization, key, drink), { code: "IDEMPOTENCY_CONFLICT" });
  await assert.rejects(open(key).submit(authorization, key, { ...drink, amount: "350" }, true), { code: "IDEMPOTENCY_CONFLICT" });
  await assert.rejects(open(key).read("Bearer " + env.tokens.b, key), { code: "NOT_FOUND_OR_NOT_VISIBLE" });
  assert.deepEqual(await env.productCounts(), counts(2));
  const turn = completed.feedback;
  assert.equal(turn.status, "completed");
  if (turn.status !== "completed") throw new Error("Expected durable feedback");
  const turns = (await agentGet(`/v1/sessions/${turn.sessionId}/turns`)).data;
  assert.equal(turns.length, 1);
  assert.equal(turns[0].id, turn.turnId);
  assert.equal(turns[0].status, "completed");
  assert.equal(turns[0].stopReason, "end_turn");
  assert.equal(turn.text, "已记下 300 毫升水。");
  assert.deepEqual(submissions, [{
    sessionId: turn.sessionId, feedbackKey: turns[0].metadata.diandiFeedbackKey, operationId: initial.receipt.operation_id,
  }]);

  await eventually(async () => workerWasBlocked());
  const outbox = async () => {
    const rows = (await env.productAudit.query("SELECT * FROM record_outbox WHERE record_id=$1", [initial.receipt.record_id])).rows;
    assert.equal(rows.length, 1);
    return rows[0]!;
  };
  const event = await outbox();
  assert.equal(event.applied_at, null);
  assert.equal(event.memory_operation_id, null);
  assert.equal(event.payload_hash, fingerprint(event.document));
  assert.deepEqual(event.document.external_record_ref, {
    system_id: "diandi-record-service", record_id: initial.receipt.record_id,
    external_version: String(initial.receipt.record_version),
  });
  const eventCoordinates = { event_id: event.event_id, stream_id: event.stream_id, stream_seq: Number(event.stream_sequence) };
  assert.deepEqual(event.document.upstream_change, eventCoordinates);

  await env.restartMemory(0);
  const memoryOperation = await eventually(async () => (await outbox()).memory_operation_id as string | null);
  const operationPath = "/v1/operations/" + memoryOperation;
  const accepted = await env.memory(operationPath, env.memoryTokens.readA);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.operation_id, memoryOperation);
  assert.equal(accepted.body.status, "accepted");
  assert.equal((await outbox()).applied_at, null);
  const inbox = (await env.memoryAudit.query("SELECT * FROM inbox WHERE operation_id=$1", [memoryOperation])).rows;
  assert.equal(inbox.length, 1);
  assert.deepEqual(inbox[0]!.document, event.document);
  assert.equal(inbox[0]!.event_id, event.event_id);
  assert.equal(inbox[0]!.stream_id, event.stream_id);
  assert.equal(inbox[0]!.stream_seq, event.stream_sequence);
  assert.equal(fingerprint(inbox[0]!.document), event.payload_hash);
  assert.deepEqual((await env.memoryAudit.query(
    "SELECT request_key FROM idempotency_keys WHERE operation_id=$1", [memoryOperation],
  )).rows, [{ request_key: event.event_id }]);
  const revisions = () => env.memoryAudit.query("SELECT version FROM source_revisions WHERE operation_id=$1", [memoryOperation]);
  assert.equal((await revisions()).rowCount, 0);

  await env.stopMemory();
  await env.restartMemory();
  const applied = await eventually(async () => {
    const result = await env.memory(operationPath, env.memoryTokens.readA);
    return result.body.status === "applied" ? result.body : undefined;
  });
  assert.equal(applied.operation_id, memoryOperation);
  assert.equal(applied.import_outcome, "source_applied");
  assert.equal(applied.source_version, 1);
  const outboxAppliedAt: Date = await eventually(async () => (await outbox()).applied_at);
  const memoryAppliedAt: Date = (await env.memoryAudit.query(
    "SELECT applied_at FROM operations WHERE operation_id=$1", [memoryOperation],
  )).rows[0].applied_at;
  assert.ok(memoryAppliedAt instanceof Date && outboxAppliedAt.getTime() >= memoryAppliedAt.getTime());
  assert.deepEqual(await outbox(), { ...event, memory_operation_id: memoryOperation, applied_at: outboxAppliedAt });
  assert.deepEqual((await revisions()).rows, [{ version: "1" }]);
  const evidence = await env.memory("/v1/evidence:batchGet", env.memoryTokens.readA,
    { refs: [{ kind: "source", id: event.document.source_id, version: 1 }], projection: "structured" });
  assert.equal(evidence.body.results[0].authority_kind, "external_committed");
  assert.equal(evidence.body.results[0].content.structured.data.value, "300");

  const failureKey = "vendor-failure";
  const savedWithFailure = await open(failureKey).submit(authorization, failureKey, drink, true);
  const failed = await eventually(async () => {
    const result = await open(failureKey).read(authorization, failureKey);
    return result.feedback.status === "failed" ? result : undefined;
  });
  assert.deepEqual(failed.receipt, savedWithFailure.receipt);
  assert.deepEqual(await open(failureKey).submit(authorization, failureKey, drink, true), failed);
  assert.deepEqual((await recordAt(failureKey)).body, failed.receipt);
  assert.deepEqual((await env.record("/v1/records/" + failed.receipt.record_id, env.tokens.a)).body, failed.record);
  assert.deepEqual(await env.productCounts(), counts(3));
  assert.equal(submissions.length, 2);
  assert.equal(submissions[1]!.operationId, failed.receipt.operation_id);
  console.log("DIANDI-002 evidence " + JSON.stringify({
    AC01: { receipt: savedOnly.receipt, sessions: 0, turns: 0, exactReadback: true },
    AC02: { receipt: completed.receipt, feedback: turn, failedReceipt: failed.receipt, failedFeedback: failed.feedback,
      turnPosts: submissions.length, recovery: "first turn response lost; original turn recovered by GET" },
    AC03: { operationId: initial.receipt.operation_id, recordId: initial.receipt.record_id,
      ...eventCoordinates, payloadHash: event.payload_hash, memoryOperation, acceptedWasPending: true,
      applied: true, memoryAppliedAt, outboxAppliedAt, sourceVersion: applied.source_version },
  }));
});
