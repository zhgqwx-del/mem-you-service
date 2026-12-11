import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { environment, eventually } from "./fixture.ts";
import { alice, drink } from "./issuer.ts";

async function checkpoint(kind: string, value?: string) {
  assert.ok(process.send, "Run DIANDI-003 from the adjacent Agent worktree");
  const ack = once(process, "message", { signal: AbortSignal.timeout(6_000) });
  process.send({ kind, value });
  assert.equal((await ack)[0], "continue");
}

test("DIANDI-003 authorized drinking history through real RecordService, Memory and Agent", { timeout: 70_000 }, async t => {
  const { baseUrl, serviceApiKey, id, version, signingKey } = JSON.parse(process.env.DIANDI_TEST_AGENT ?? "");
  const readers = JSON.parse(process.env.DIANDI_TEST_READERS ?? "");
  const env = await environment(t, { origin: baseUrl, tenantId: alice.tenant_id, apiKey: serviceApiKey, id, version, historySigningKey: signingKey }, readers);
  await checkpoint("memory", env.memoryUrl);
  const workerBlocked = await env.startWorker();
  const owner = env.tokens.a;
  const other = env.tokens.b;

  async function deliver(key: string, token: string, amount?: string, requested = true) {
    const body = amount === undefined ? undefined : {
      amount, requested, occurred_at: drink.occurred_at, timezone: drink.timezone,
    };
    const result = await env.record("/v1/drink-feedback/" + key, token, body);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.receipt.status, "committed");
    return result.body;
  }
  async function readOutcome(key: string, token: string, status: "completed" | "failed") {
    return eventually(async () => {
      const result = await deliver(key, token);
      return result.feedback.status === status ? result : undefined;
    }, 12_000);
  }
  async function originalReceipt(key: string, token: string, expected: object) {
    const receipt = await env.record("/v1/record-operations?client_operation_id=" + key, token);
    assert.equal(receipt.status, 200);
    assert.deepEqual(receipt.body, expected);
  }
  async function outbox(recordId: string) {
    const result = await env.productAudit.query("SELECT * FROM record_outbox WHERE record_id=$1", [recordId]);
    assert.equal(result.rows.length, 1);
    return result.rows[0]!;
  }
  async function applied(recordId: string) {
    return eventually(async () => {
      const event = await outbox(recordId);
      return event.applied_at && event;
    });
  }
  async function readAgent(path: string) {
    const response = await fetch(baseUrl + path, {
      headers: { authorization: "Bearer " + serviceApiKey, "x-user-id": alice.owner_id },
      signal: AbortSignal.timeout(4_000),
    });
    return { status: response.status, text: await response.text() };
  }

  await env.stopMemory();
  const saved = await deliver("isolated-save", owner, "271", false);
  assert.deepEqual(saved.feedback, { status: "skipped" });
  assert.deepEqual(await deliver("isolated-save", owner, "271", false), saved);
  await originalReceipt("isolated-save", owner, saved.receipt);
  assert.deepEqual(await env.productCounts(), { operations: 1, records: 1, receipts: 1, outbox: 1 });
  const trace = await env.productAudit.query("SELECT requested,session_id,turn_id FROM record_feedback");
  assert.deepEqual(trace.rows, [{ requested: false, session_id: null, turn_id: null }]);
  const beforeReplay = await outbox(saved.receipt.record_id);
  assert.equal(beforeReplay.applied_at, null);
  assert.equal(beforeReplay.memory_operation_id, null);
  await eventually(async () => workerBlocked());
  await checkpoint("saved-only");
  await env.restartMemory();
  const recovered = await applied(saved.receipt.record_id);
  assert.equal(recovered.event_id, beforeReplay.event_id);
  assert.equal(recovered.payload_hash, beforeReplay.payload_hash);
  const revisions = await env.memoryAudit.query("SELECT version FROM source_revisions WHERE operation_id=$1", [recovered.memory_operation_id]);
  assert.deepEqual(revisions.rows.map(row => Number(row.version)), [1]);

  const historical = await deliver("old-drink", owner, "617", false);
  const historicalEvent = await applied(historical.receipt.record_id);
  const sourceId = historicalEvent.document.source_id;
  const requested = await deliver("authorized-history", owner, "422");
  const finished = await readOutcome("authorized-history", owner, "completed");
  await checkpoint("owner-session", finished.feedback.sessionId);
  assert.deepEqual(finished.receipt, requested.receipt);
  await originalReceipt("authorized-history", owner, requested.receipt);
  assert.equal(finished.feedback.text, "已结合本人历史提供饮水反馈。");
  const currentEvent = await applied(requested.receipt.record_id);
  const protectedOutcome = await env.productAudit.query("SELECT outcome FROM record_feedback WHERE client_operation_id=$1", ["authorized-history"]);
  assert.equal(protectedOutcome.rows.length, 1);
  assert.equal(JSON.stringify(protectedOutcome.rows[0].outcome).includes(finished.feedback.text), false);
  const rawEvents = await readAgent(`/v1/sessions/${finished.feedback.sessionId}/events?after=0`);
  assert.equal(rawEvents.status, 400);
  assert.equal(rawEvents.text.includes(finished.feedback.text), false);

  const denied = await env.memory("/v1/context:prepare", env.memoryTokens.readB, {
    turn_ref: { session_id: "negative-session", turn_id: "negative-turn" },
    purpose: "respond_to_record", about_entity_id: alice.self_subject_id,
    current_input: { source_id: sourceId }, domains: ["hydration"], time_basis: "recorded_at",
  }, "negative-prepare");
  assert.ok([403, 404].includes(denied.status), JSON.stringify(denied.body));
  assert.equal(JSON.stringify(denied.body).includes(sourceId), false);
  const transposed = await env.memory("/v1/context:prepare", env.memoryTokens.readA, {
    turn_ref: { session_id: "transposed-session", turn_id: "transposed-turn" },
    purpose: "respond_to_record", about_entity_id: alice.self_subject_id,
    current_input: { source_id: currentEvent.document.source_id }, domains: ["hydration"], time_basis: "recorded_at",
  }, "transposed-grant", { "x-diandi-expected-tenant": alice.tenant_id, "x-diandi-expected-owner": "owner-b" });
  assert.ok([403, 404].includes(transposed.status), JSON.stringify(transposed.body));
  assert.equal(JSON.stringify(transposed.body).includes(sourceId), false);
  const foreign = await env.record("/v1/drink-feedback/authorized-history", other);
  assert.equal(foreign.status, 404);
  const bob = await deliver("other-history", other, "512");
  const bobResult = await readOutcome("other-history", other, "completed");
  assert.deepEqual(bobResult.receipt, bob.receipt);
  assert.equal(bobResult.feedback.text, "已记录本人饮水。");

  await checkpoint("block-validation");
  const unverified = await deliver("validation-down", owner, "481");
  const rejected = await readOutcome("validation-down", owner, "failed");
  assert.deepEqual(rejected.receipt, unverified.receipt);
  await originalReceipt("validation-down", owner, unverified.receipt);
  const recentEvent = await applied(unverified.receipt.record_id);

  await checkpoint("arm-in-flight");
  const inFlight = once(process, "message", { signal: AbortSignal.timeout(10_000) });
  const changed = await deliver("change-during-model", owner, "461");
  assert.equal((await inFlight)[0], "model-in-flight");
  await originalReceipt("change-during-model", owner, changed.receipt);
  const current = await applied(changed.receipt.record_id);
  async function correct(previous: typeof historicalEvent.document, sequence: number, value: string) {
    const eventId = randomUUID();
    const correction = await env.memory("/v1/sources:upsert", env.memoryTokens.importA, {
      ...previous,
      external_record_ref: { ...previous.external_record_ref, external_version: "2" },
      content: { structured: { ...previous.content.structured, data: { ...previous.content.structured.data, value } } },
      upstream_change: { ...previous.upstream_change, event_id: eventId, stream_seq: sequence },
    }, eventId);
    assert.equal(correction.status, 202, JSON.stringify(correction.body));
    await eventually(async () => {
      const operation = await env.memory("/v1/operations/" + correction.body.operation_id, env.memoryTokens.readA);
      return operation.status === 200 && operation.body.status === "applied";
    });
    const updated = await env.memoryAudit.query("SELECT head_version FROM sources WHERE source_id=$1", [previous.source_id]);
    assert.deepEqual(updated.rows.map(row => Number(row.head_version)), [2]);
  }
  const next = Number(current.stream_sequence) + 1;
  // The held request uses the most recent evidence. The earlier feedback also has an
  // independent dependency that must no longer be replayed once its source changes.
  await correct(recentEvent.document, next, "482");
  await correct(historicalEvent.document, next + 1, "619");
  await checkpoint("release-in-flight");
  const interrupted = await readOutcome("change-during-model", owner, "failed");
  assert.deepEqual(interrupted.receipt, changed.receipt);
  assert.equal(typeof interrupted.feedback.sessionId, "string");
  assert.equal(typeof interrupted.feedback.turnId, "string");
  const discarded = await readAgent(`/v1/sessions/${interrupted.feedback.sessionId}/items?turnId=${interrupted.feedback.turnId}&limit=10`);
  assert.ok([200, 404, 409, 503].includes(discarded.status));
  assert.equal(discarded.text.includes("这条在途历史正文必须被丢弃。"), false);
  const final = await readAgent(`/v1/sessions/${finished.feedback.sessionId}/items?turnId=${finished.feedback.turnId}&limit=10`);
  assert.ok([200, 404, 409, 503].includes(final.status));
  assert.equal(final.text.includes(finished.feedback.text), false);
  const staleProduct = await deliver("authorized-history", owner);
  assert.deepEqual(staleProduct.receipt, requested.receipt);
  assert.equal(JSON.stringify(staleProduct.feedback).includes(finished.feedback.text), false);
  assert.equal(JSON.stringify(interrupted.feedback).includes("这条在途历史正文必须被丢弃。"), false);
  console.log("DIANDI-003 evidence " + JSON.stringify({
    AC01: { sourceId, version: 1, currentSourceId: currentEvent.document.source_id, receipt: requested.receipt.operation_id },
    AC02: { unauthorizedStatus: denied.status, transposedGrantStatus: transposed.status, foreignReceiptStatus: foreign.status },
    AC03: { preDispatchRejected: rejected.feedback.status, postDispatchRejected: interrupted.feedback.status,
      staleReadStatus: final.status, inFlightSourceId: recentEvent.document.source_id,
      versionChangeApplied: true, committedReceiptPreserved: true },
    AC04: { eventId: recovered.event_id, sourceRevisions: revisions.rowCount, savedOnlyRequests: 0, exactReplay: true },
  }));
});
