import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { feedbackAgent, type HistoryQuery } from "../src/feedback-agent.ts";
import { historyAnswerContext } from "../src/history-answer.ts";

test("binds narrow answer fields without changing signatures of earlier history requests", async () => {
  const scope = { tenant_id: "tenant", owner_id: "owner", self_subject_id: "entity" };
  const sessionId = "session";
  const feedbackKey = "feedback";
  const source = { sourceId: "source", sourceGroupId: "group" };
  const signingKey = "12".repeat(32);
  const query = { text: "2026年11月24日那次是什么时候、喝了几毫升？", timeBasis: "occurred" } as const;
  const answer = historyAnswerContext(query.text);
  assert.ok(answer);
  assert.deepEqual(answer.history_answer_fields, ["occurred_at", "amount_ml"]);
  const facts = { intent: "requested", ...answer };
  const signedQuery: HistoryQuery = { ...query, answerFields: answer.history_answer_fields };
  const prefix = [scope.tenant_id, scope.owner_id, sessionId, feedbackKey, scope.self_subject_id, "source", "group"];
  const cases = [
    { value: undefined, bytes: JSON.stringify(prefix) },
    { value: query, bytes: JSON.stringify([...prefix, query.text, "occurred"]) },
    { value: signedQuery, bytes: JSON.stringify([...prefix, query.text, "occurred", ["occurred_at", "amount_ml"]]) },
  ];
  for (const { value, bytes } of cases) {
    let body: unknown;
    const agent = feedbackAgent({ origin: "http://127.0.0.1:5989", tenantId: scope.tenant_id, apiKey: "fixture-key",
      id: "agent", version: 1, historySigningKey: signingKey }, async request => {
      body = await request.json();
      return Response.json({ turn: { id: "turn", sessionId, status: "inProgress", metadata: { diandiFeedbackKey: feedbackKey } } },
        { status: 202 });
    });
    assert.equal(await agent.submit(scope, sessionId, feedbackKey, facts, source, value), "turn");
    const signature = createHmac("sha256", Buffer.from(signingKey, "hex")).update(bytes).digest("hex");
    assert.deepEqual(body, { input: [{ type: "text", text: JSON.stringify(facts) }], metadata: {
      diandiFeedbackKey: feedbackKey,
      diandiHistory: { entityId: scope.self_subject_id, ...source, signature, ...(value ? { historyQuery: value } : {}) },
    }, busyPolicy: "reject", stream: false });
    assert.ok(!JSON.stringify(facts).includes(query.text));
  }
});

test("binds the authorized weight source version without embedding its value or a current input", async () => {
  const scope = { tenant_id: "tenant", owner_id: "owner", self_subject_id: "entity" };
  const signingKey = "12".repeat(32);
  const source = { sourceId: "weight-source", sourceGroupId: "weight-group" };
  const weightReview = { sourceVersion: 2 };
  const facts = { intent: "review_weight", receipt: { status: "committed", record_version: 2 } };
  let body: unknown;
  const agent = feedbackAgent({ origin: "http://127.0.0.1:5989", tenantId: scope.tenant_id, apiKey: "fixture-key",
    id: "agent", version: 1, historySigningKey: signingKey }, async request => {
    body = await request.json();
    return Response.json({ turn: { id: "turn", sessionId: "session", status: "inProgress",
      metadata: { diandiFeedbackKey: "review" } } }, { status: 202 });
  });
  assert.equal(await agent.submit(scope, "session", "review", facts, source, undefined, weightReview), "turn");
  const signature = createHmac("sha256", Buffer.from(signingKey, "hex"))
    .update(JSON.stringify(["tenant", "owner", "session", "review", "entity", "weight-source", "weight-group", ["health.weight", 2]]))
    .digest("hex");
  assert.deepEqual(body, { input: [{ type: "text", text: JSON.stringify(facts) }], metadata: {
    diandiFeedbackKey: "review", diandiHistory: { entityId: "entity", ...source, weightReview, signature },
  }, busyPolicy: "reject", stream: false });
  await assert.rejects(agent.submit(scope, "session", "review", facts, source, undefined, { sourceVersion: 0 }),
    /Invalid protected weight review descriptor/);
});
