import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { checkpoint } from "./diandi-checkpoint.ts";
import { environment, eventually } from "./fixture.ts";
import { alice, bob, drink } from "./issuer.ts";

type Receipt = { status: "committed"; operation_id: string; record_id: string; record_version: number };
type OutboxEvent = {
  event_id: string;
  stream_sequence: string;
  memory_operation_id: string | null;
  applied_at: Date | null;
  document: {
    source_id: string;
    source_group_id: string;
    domains: string[];
    external_record_ref: { record_id: string; external_version: string };
    content: { structured: { schema_id: string; schema_version: number; data: { value: string; unit: string } } };
  };
};

test("DIANDI-010 weight correction and a protected, version-bound review through real RecordService and Agent", { timeout: 130_000 }, async t => {
  const { baseUrl, serviceApiKey, id, version, signingKey } = JSON.parse(process.env.DIANDI_TEST_AGENT ?? "");
  const { readers, cleanup } = JSON.parse(process.env.DIANDI_TEST_D3_JSON ?? "");
  const marker = process.env.DIANDI_TEST_D10_REPLY;
  assert.ok(marker, "Run DIANDI-010 from the adjacent Agent worktree");
  const weight = "health.weight";
  const env = await environment(t, { origin: baseUrl, tenantId: alice.tenant_id, apiKey: serviceApiKey, id, version, historySigningKey: signingKey },
    readers, { agentId: id, cleanup, domains: ["hydration", weight] });
  const controls = env.lifecycleControls;
  assert.ok(controls);
  await checkpoint({ kind: "memory", value: env.memoryUrl });
  await env.startWorker();

  const operations = "/v1/record-operations";
  const reviewPath = "/v1/weight-feedback/weight-review-v2";
  const { a: owner, b: other } = env.tokens;
  const initial = { kind: "confirmed_weight", value: "65", unit: "kg", occurred_at: drink.occurred_at, timezone: drink.timezone };
  const expected = (value: string) => ({ schema_id: weight, schema_version: 1,
    data: { value, unit: "kg", measurement_method: "user_reported" } });

  async function submit(token: string, input: object, key: string) {
    const receipt = await env.record(operations, token, input, key);
    assert.equal(receipt.status, 201, JSON.stringify(receipt.body));
    assert.equal(receipt.body.status, "committed");
    return receipt.body as Receipt;
  }

  async function events(recordId: string) {
    return (await env.productAudit.query<OutboxEvent>(`SELECT event_id,stream_sequence,memory_operation_id,applied_at,document
      FROM record_outbox WHERE record_id=$1 ORDER BY stream_sequence`, [recordId])).rows;
  }

  async function applied(receipt: Receipt) {
    return await eventually(async () => {
      const event = (await events(receipt.record_id))[receipt.record_version - 1];
      return event?.applied_at && event;
    });
  }

  const record = (receipt: Receipt, token = owner) => env.record(`/v1/records/${receipt.record_id}`, token);
  const readReceipt = (receipt: Receipt) => env.record(`${operations}/${receipt.operation_id}`, owner);
  const evidence = (token: string, sourceId: string, sourceVersion: number) => env.memory("/v1/evidence:batchGet", token, {
    refs: [{ kind: "source", id: sourceId, version: sourceVersion }], projection: "structured",
  });

  const original = await submit(owner, initial, "weight-create-v1");
  const first = await applied(original);
  assert.equal(original.record_version, 1);
  const sourceId = first.document.source_id;
  const before = await record(original);
  assert.equal(before.status, 200, JSON.stringify(before.body));
  assert.equal(before.body.value, "65");
  const beforeEvidence = await evidence(controls.a.erase, sourceId, 1);
  assert.equal(beforeEvidence.status, 200, JSON.stringify(beforeEvidence.body));
  assert.deepEqual(beforeEvidence.body.results[0].content.structured, expected("65"));

  // A newer same-domain source, a same-account hydration source and a foreign weight must never be substituted.
  const otherDate = "2026-11-26T18:00:00-08:00";
  const nearer = await applied(await submit(owner, { ...initial, value: "68", occurred_at: otherDate }, "weight-nearer"));
  const foreign = await applied(await submit(other, { ...initial, value: "73", occurred_at: otherDate }, "weight-foreign"));
  const hydration = await applied(await submit(owner, { ...drink, amount: "555", occurred_at: otherDate }, "weight-hydration-distractor"));
  assert.equal(new Set([nearer.document.source_id, foreign.document.source_id, hydration.document.source_id, sourceId]).size, 4);

  // Accept the corrected event into the actual inbox before turning its application back on.
  await env.stopMemory();
  await env.restartMemory(0);
  const correction = { kind: "corrected_weight", record_id: original.record_id, expected_record_version: 1, value: "64.5", unit: "kg" };
  assert.equal((await env.record(operations, other, correction, "weight-foreign-correction")).status, 404);
  const attempts = await Promise.all(["weight-correct-v2-left", "weight-correct-v2-right"].map(async key => ({
    key, response: await env.record(operations, owner, correction, key),
  })));
  assert.deepEqual(attempts.map(attempt => attempt.response.status).sort(), [201, 409]);
  const acceptedCorrection = attempts.find(attempt => attempt.response.status === 201)!;
  const rejectedCorrection = attempts.find(attempt => attempt.response.status === 409)!;
  assert.equal(rejectedCorrection.response.body.error.code, "RECORD_VERSION_CONFLICT");
  const corrected = acceptedCorrection.response.body as Receipt;
  assert.equal(corrected.status, "committed");
  assert.equal(corrected.record_id, original.record_id);
  assert.equal(corrected.record_version, 2);
  const accepted = await eventually(async () => {
    const event = (await events(original.record_id))[1];
    return event?.memory_operation_id ? event : undefined;
  });
  assert.equal(accepted.applied_at, null);
  const imported = await env.memory(`/v1/operations/${accepted.memory_operation_id}`, env.memoryTokens.importA);
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  assert.equal(imported.body.status, "accepted");
  const current = await record(corrected);
  assert.equal(current.status, 200, JSON.stringify(current.body));
  assert.deepEqual({ value: current.body.value, unit: current.body.unit, version: current.body.record_version },
    { value: "64.5", unit: "kg", version: 2 });
  assert.notEqual(current.body.value, before.body.value);
  const conflictingReview = await env.record("/v1/weight-feedback/weight-review-stale", owner, {
    record_id: original.record_id, record_version: 1,
  });
  assert.equal(conflictingReview.status, 409, JSON.stringify(conflictingReview.body));
  assert.equal(conflictingReview.body.error.code, "RECORD_VERSION_CONFLICT");
  const reviewInput = { record_id: corrected.record_id, record_version: corrected.record_version };
  const pending = await env.record(reviewPath, owner, reviewInput);
  assert.equal(pending.status, 200, JSON.stringify(pending.body));
  assert.equal(pending.body.feedback.status, "pending");
  assert.equal(pending.body.feedback.text, undefined);

  await env.stopMemory();
  await env.restartMemory();
  const latest = await applied(corrected);
  assert.equal(latest.document.source_id, sourceId);
  assert.equal(latest.document.source_group_id, first.document.source_group_id);
  assert.equal(latest.document.external_record_ref.record_id, original.record_id);
  assert.equal(latest.document.external_record_ref.external_version, "2");
  assert.notEqual(latest.event_id, first.event_id);
  assert.ok(Number(latest.stream_sequence) > Number(first.stream_sequence));
  assert.deepEqual(latest.document.domains, [weight]);
  assert.deepEqual(latest.document.content.structured, expected("64.5"));
  const originalRetry = await env.record(operations, owner, initial, "weight-create-v1");
  const correctionRetry = await env.record(operations, owner, correction, acceptedCorrection.key);
  assert.equal(originalRetry.status, 200);
  assert.deepEqual(originalRetry.body, original);
  assert.equal(correctionRetry.status, 200);
  assert.deepEqual(correctionRetry.body, corrected);
  assert.equal((await env.record(operations, owner, correction, "weight-conflicting-version")).status, 409);
  assert.equal((await events(original.record_id)).length, 2);

  const staleEvidence = await evidence(controls.a.erase, sourceId, 1);
  assert.equal(staleEvidence.status, 200, JSON.stringify(staleEvidence.body));
  assert.equal(staleEvidence.body.results[0].status, "STALE_REFERENCE");
  assert.deepEqual(staleEvidence.body.results[0].current_ref, { kind: "source", id: sourceId, version: 2 });
  assert.equal(staleEvidence.body.results[0].content, undefined);
  const currentEvidence = await evidence(controls.a.erase, sourceId, 2);
  assert.equal(currentEvidence.status, 200, JSON.stringify(currentEvidence.body));
  assert.deepEqual(currentEvidence.body.results[0].content.structured, expected("64.5"));
  const foreignEvidence = await evidence(controls.b.erase, sourceId, 2);
  assert.equal(foreignEvidence.status, 200, JSON.stringify(foreignEvidence.body));
  assert.equal(foreignEvidence.body.results[0].status, "NOT_FOUND_OR_NOT_VISIBLE");
  assert.equal(foreignEvidence.body.results[0].content, undefined);
  assert.equal((await record(corrected, other)).status, 404);
  assert.equal((await env.record(reviewPath, other, reviewInput)).status, 404);

  const dispatched = await env.record(reviewPath, owner, reviewInput);
  assert.equal(dispatched.status, 200, JSON.stringify(dispatched.body));
  const reviewed = await eventually(async () => {
    const response = await env.record(reviewPath, owner);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.feedback.status === "completed" ? response.body : undefined;
  });
  assert.deepEqual(reviewed.receipt, corrected);
  assert.equal(reviewed.record.value, "64.5");
  assert.equal(reviewed.feedback.text, marker);
  const { sessionId, turnId } = reviewed.feedback;
  assert.match(sessionId, /^sess_/);
  assert.match(turnId, /^turn_/);
  await checkpoint({ kind: "owner-session", value: sessionId });
  const exactReview = await env.record(reviewPath, owner, reviewInput);
  assert.equal(exactReview.status, 200);
  assert.deepEqual(exactReview.body, reviewed);
  const wrongReplay = await env.record(reviewPath, owner, { ...reviewInput, record_version: 1 });
  assert.equal(wrongReplay.status, 409);
  assert.equal(wrongReplay.body.error.code, "IDEMPOTENCY_CONFLICT");
  assert.equal((await env.record(reviewPath, other)).status, 404);

  await checkpoint({ kind: "stop-host" }, 20_000);
  const grantId = createHash("sha256").update(env.memoryTokens.readA).digest("hex").slice(0, 16);
  const revoked = await env.memory("/v1/access:apply", controls.a.access, { grant_id: grantId, expected_policy_epoch: 1, status: "revoked" }, "weight-revoke", {
    "x-diandi-expected-tenant": alice.tenant_id, "x-diandi-expected-owner": alice.owner_id,
  });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
  assert.equal(revoked.body.status, "revoked");
  const cleanupPath = `/v1/operations/${revoked.body.operation_id}`;
  const queuedCleanup = await env.memory(cleanupPath, controls.a.erase);
  assert.equal(queuedCleanup.body.consumer_cleanup.status, "pending");
  assert.equal(queuedCleanup.body.consumer_cleanup.required_consumers, 1);
  await checkpoint({ kind: "restart-host" }, 20_000);
  await checkpoint({ kind: "verify-cleaned", sessionId, turnId, ownerId: alice.owner_id }, 20_000);
  const completedCleanup = await eventually(async () => {
    const result = await env.memory(cleanupPath, controls.a.erase);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body.consumer_cleanup.status === "completed" ? result.body.consumer_cleanup : undefined;
  });
  assert.equal(completedCleanup.acknowledged_consumers, 1);
  const denied = await env.record(reviewPath, owner);
  assert.equal(denied.status, 200, JSON.stringify(denied.body));
  assert.equal(denied.body.feedback.status, "failed");
  assert.equal(denied.body.feedback.text, undefined);
  assert.deepEqual(denied.body.receipt, corrected);
  assert.deepEqual((await readReceipt(original)).body, original);
  assert.deepEqual((await readReceipt(corrected)).body, corrected);
  assert.deepEqual((await record(corrected)).body, current.body);
  const revokedReader = await evidence(env.memoryTokens.readA, sourceId, 2);
  assert.equal(revokedReader.status, 403, JSON.stringify(revokedReader.body));
  assert.equal(revokedReader.body.error.code, "GRANT_REVOKED");
  const unaffected = await evidence(controls.b.erase, foreign.document.source_id, 1);
  assert.equal(unaffected.status, 200, JSON.stringify(unaffected.body));
  assert.deepEqual(unaffected.body.results[0].content.structured, expected("73"));

  console.log("DIANDI-010 evidence " + JSON.stringify({ sourceId, originalVersion: 1, correctedVersion: 2,
    staleEvidenceRejected: true, mirrorPendingRejected: true, foreignEvidenceDenied: true,
    concurrentCorrectionRejected: true, revokedFeedbackUnreadable: true, sessionId, turnId }));
});
