import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { environment, eventually } from "./fixture.ts";
import { startRecordH5 } from "./h5-fixture.ts";
import { alice, bob, drink } from "./issuer.ts";

type Reply = { sessionId: string; turnId: string; marker: string; ownerId: string };
type ProductResult = {
  receipt: { status: string; record_id: string; operation_id: string; record_version: number };
  record: { amount: string };
  feedback: { status: string; sessionId?: string; turnId?: string; text?: string };
};

async function checkpoint(kind: string, fields?: { value: string } | Reply | { sourceId: string; sourceGroupId: string; scope: string }) {
  assert.ok(process.send, "Run the D3 integration from the adjacent Agent worktree");
  const ack = once(process, "message", { signal: AbortSignal.timeout(20_000) });
  process.send({ kind, ...fields });
  assert.equal((await ack)[0], "continue", `Host checkpoint ${kind} failed`);
}

test("DIANDI-004 memory-only erase and independent revoke lifecycle through real RecordService and Agent", { timeout: 130_000 }, async t => {
  const { baseUrl, serviceApiKey, id, version, signingKey } = JSON.parse(process.env.DIANDI_TEST_AGENT ?? "");
  const { readers, cleanup } = JSON.parse(process.env.DIANDI_TEST_D3_JSON ?? "");
  const env = await environment(t, { origin: baseUrl, tenantId: alice.tenant_id, apiKey: serviceApiKey, id, version, historySigningKey: signingKey },
    readers, { agentId: id, cleanup });
  const controls = env.lifecycleControls;
  assert.ok(controls);
  await checkpoint("memory", { value: env.memoryUrl });
  await env.startWorker();
  const owner = env.tokens.a;
  const other = env.tokens.b;
  const answerEvaluation = process.env.DIANDI_TEST_D8_ANSWERS === "1";
  const answerAbstention = process.env.DIANDI_TEST_D9_ABSTENTION === "1";
  const h5Options = { baseUrl, serviceApiKey, id, version, productUrl: env.productUrl };
  const h5 = process.env.DIANDI_TEST_D7_H5 === "1" ? {
    a: await startRecordH5(t, { ...h5Options, ownerId: alice.owner_id, productToken: owner }),
    b: await startRecordH5(t, { ...h5Options, ownerId: bob.owner_id, productToken: other }),
  } : undefined;
  const operationKeys = new Map<string, string>();
  function operationKey(label: string) {
    if (!h5) return label;
    let key = operationKeys.get(label);
    if (key === undefined) {
      key = randomUUID();
      operationKeys.set(label, key);
    }
    return key;
  }

  const drinkBody = (amount: string, requested: boolean, historyQuery?: string, occurredAt = drink.occurred_at) => ({
    amount, requested, occurred_at: occurredAt, timezone: drink.timezone,
    ...(historyQuery === undefined ? {} : { history_query: historyQuery }),
  });

  async function result(label: string, productToken: string, amount?: string, requested = true,
    historyQuery?: string, occurredAt?: string): Promise<ProductResult> {
    const key = operationKey(label);
    const body = amount === undefined ? undefined : drinkBody(amount, requested, historyQuery, occurredAt);
    const proxy = productToken === owner ? h5?.a : h5?.b;
    const browser = await proxy?.browser();
    const visible = proxy && browser ? await proxy.result(await browser.call(body ? "POST" : "GET", key, body)) : undefined;
    // The protected product read supplies the session and turn IDs to the lifecycle fixture.
    const response = await env.record("/v1/drink-feedback/" + key, productToken, browser ? undefined : body);
    assert.equal(response.status, 200, `RecordService request ${label}`);
    assert.equal(response.body.receipt.status, "committed");
    const product = response.body as ProductResult;
    if (visible) {
      const { status, operation_id, record_id, record_version } = product.receipt;
      assert.deepEqual(visible.receipt, { status, operation_id, record_id, record_version });
      assert.deepEqual(visible.record, { amount: product.record.amount, unit: "ml" });
      if (visible.feedback.status !== product.feedback.status) {
        // A turn may finish between the browser response and the fixture's protected read.
        assert.deepEqual(visible.feedback, { status: "pending" });
        assert.ok(product.feedback.status === "completed" || product.feedback.status === "failed");
        const { text: _completedText, ...feedback } = product.feedback;
        return { ...product, feedback: { ...feedback, status: "pending" } };
      }
      assert.deepEqual(visible.feedback, product.feedback.status === "completed"
        ? { status: "completed", text: product.feedback.text } : { status: product.feedback.status });
    }
    return product;
  }

  async function feedback(key: string, productToken: string, ownerId: string, amount: string, marker: string,
    historyQuery?: string, occurredAt?: string) {
    const holdPrepare = Boolean(h5 && historyQuery);
    if (holdPrepare) await checkpoint("hold-h5-prepare");
    const [submitted, current] = await Promise.all([
      result(key, productToken, amount, true, historyQuery, occurredAt),
      holdPrepare ? releaseWhenMirrored(key, ownerId) : undefined,
    ]);
    const completed = await eventually(async () => {
      const current = await result(key, productToken);
      return current.feedback.status === "completed" ? current : undefined;
    }, 12_000);
    assert.deepEqual(completed.receipt, submitted.receipt);
    assert.equal(completed.feedback.text, marker);
    const { sessionId, turnId } = completed.feedback;
    assert.ok(sessionId && turnId);
    await checkpoint("owner-session", { value: sessionId });
    return { completed, reply: { sessionId, turnId, marker, ownerId }, current };
  }

  async function applied(original: ProductResult) {
    return eventually(async () => {
      const rows = (await env.productAudit.query("SELECT * FROM record_outbox WHERE record_id=$1", [original.receipt.record_id])).rows;
      assert.equal(rows.length, 1);
      const event = rows[0];
      return event.applied_at && event;
    });
  }

  async function releaseWhenMirrored(label: string, ownerId: string) {
    // Keep the real prepare call waiting until the current source can compete for retrieval.
    const current = await eventually(async () => {
      const { rows } = await env.productAudit.query(`SELECT o.document->>'source_id' AS "sourceId",
          o.document->>'source_group_id' AS "sourceGroupId"
        FROM record_feedback f JOIN record_receipts r USING (operation_id)
        JOIN record_outbox o ON o.record_id=r.record_id
        WHERE f.client_operation_id=$1 AND f.tenant_id=$2 AND f.owner_id=$3 AND o.applied_at IS NOT NULL`,
      [operationKey(label), alice.tenant_id, ownerId]);
      assert.ok(rows.length <= 1);
      return rows[0] as { sourceId: string; sourceGroupId: string } | undefined;
    }, 1_700);
    await checkpoint("release-h5-prepare", { ...current, scope: ownerId });
    return current;
  }

  async function unchanged(original: ProductResult, productToken: string) {
    const receipt = await env.record("/v1/record-operations/" + original.receipt.operation_id, productToken);
    assert.equal(receipt.status, 200);
    assert.deepEqual(receipt.body, original.receipt);
    const record = await env.record("/v1/records/" + original.receipt.record_id, productToken);
    assert.equal(record.status, 200);
    assert.deepEqual(record.body, original.record);
  }

  async function noOldFeedback(original: ProductResult, key: string, productToken: string, reply: Reply) {
    const current = await result(key, productToken);
    assert.deepEqual(current.receipt, original.receipt);
    assert.deepEqual(current.record, original.record);
    assert.notEqual(current.feedback.status, "completed");
    assert.equal(JSON.stringify(current.feedback).includes(reply.marker), false);
    assert.equal(current.feedback.sessionId, reply.sessionId);
    assert.equal(current.feedback.turnId, reply.turnId);
    return current;
  }

  async function cleanupProgress(operation: string, token: string) {
    const status = await env.memory("/v1/operations/" + operation, token);
    assert.equal(status.status, 200, `lifecycle operation ${operation}`);
    assert.equal(status.body.operation_id, operation);
    return status.body.consumer_cleanup;
  }

  async function acknowledged(operation: string, token: string, count = 1) {
    const progress = await eventually(async () => {
      const entry = await cleanupProgress(operation, token);
      return entry?.status === "completed" ? entry : undefined;
    }, 20_000);
    assert.equal(progress.required_consumers, count);
    assert.equal(progress.acknowledged_consumers, count);
  }

  async function memoryAmount(sourceId: string, operationId: string, amount: string) {
    const { rows } = await env.memoryAudit.query(`SELECT
      (SELECT count(*)::int FROM source_revisions WHERE source_id=$1 AND document#>>'{content,structured,data,value}'=$3) AS revisions,
      (SELECT count(*)::int FROM inbox WHERE operation_id=$2 AND document#>>'{content,structured,data,value}'=$3) AS inbox`,
    [sourceId, operationId, amount]);
    return rows[0];
  }

  async function prepare(reader: string, entity: string, suffix: string) {
    return env.memory("/v1/context:prepare", reader, {
      turn_ref: { session_id: `fixture-session-${suffix}`, turn_id: `fixture-turn-${suffix}` },
      purpose: "respond_to_record", about_entity_id: entity, current_input: { source_id: `fixture-current-${suffix}` },
      domains: ["hydration"], time_basis: "recorded_at",
    }, `fixture-prepare-${suffix}`);
  }

  const aRecord = await result("d3-record-a", owner, "631", false);
  const aEvent = await applied(aRecord);
  const sourceA = aEvent.document.source_id;
  assert.deepEqual(await memoryAmount(sourceA, aEvent.memory_operation_id, "631"), { revisions: 1, inbox: 1 });
  const otherDay = "2026-11-26T14:30:00-08:00";
  const distractor = await applied(await result("d6-distractor-a", owner, "832", false, undefined, h5 ? otherDay : undefined));
  let foreign: { document: { source_id: string } } | undefined;
  if (h5) {
    foreign = await applied(await result("d7-distractor-b", other, "631", false, undefined, otherDay));
    assert.equal(aRecord.feedback.status, "skipped");
    assert.deepEqual(await result("d3-record-a", owner), aRecord);
    const [mine, theirs] = await Promise.all([h5.a.browser(), h5.b.browser()]);
    assert.notEqual(mine.recordScope, theirs.recordScope);
    const forbiddenRead = await theirs.call("GET", operationKey("d3-record-a"));
    assert.equal(forbiddenRead.status, 404);
    assert.ok(!(await forbiddenRead.text()).includes(aRecord.receipt.record_id));
    await checkpoint("h5-saved-only");
  }
  const historyQuery = answerEvaluation ? "之前那次 0.631 升是什么时候？" : "找一下之前 0.631 升的饮水记录";
  const aAmount = h5 ? "631" : "432";
  const sameDayLater = h5 ? "2026-11-24T17:30:00-08:00" : undefined;
  const timeQueryOccurredAt = answerEvaluation ? "2026-11-25T17:30:00-08:00" : sameDayLater;
  const aOld = await feedback("d3-before-erase", owner, alice.owner_id, aAmount, "diandi004-a-before-erase", historyQuery, timeQueryOccurredAt);
  assert.deepEqual(await result("d3-before-erase", owner, aAmount, true, historyQuery, timeQueryOccurredAt), aOld.completed);
  const amountQuery = "2026年11月24日那次喝了多少？";
  const aAmountAnswer = answerEvaluation ? await feedback("d8-before-erase-amount", owner, alice.owner_id, "670",
    "diandi008-a-before-erase-amount", amountQuery, sameDayLater) : undefined;
  const erasedConsumers = aAmountAnswer ? 2 : 1;
  const browser = await h5?.a.browser();
  for (const query of ["找一下之前 0.832 升的饮水记录", undefined]) {
    const key = operationKey("d3-before-erase");
    const body = drinkBody(aAmount, true, query, timeQueryOccurredAt);
    const conflict = browser ? await browser.call("POST", key, body) : await env.record("/v1/drink-feedback/" + key, owner, body);
    assert.equal(conflict.status, 409);
    if (conflict instanceof Response) assert.deepEqual(await conflict.json(), { error: "record_request_rejected" });
    else assert.equal(conflict.body.error.code, "IDEMPOTENCY_CONFLICT");
  }
  for (const body of [drinkBody("432", false, historyQuery), drinkBody("432", true, "水".repeat(1_366))]) {
    const key = operationKey("d6-invalid-query");
    const malformed = browser ? await browser.call("POST", key, body) : await env.record("/v1/drink-feedback/" + key, owner, body);
    assert.equal(malformed.status, 400);
    if (malformed instanceof Response) await malformed.body?.cancel();
  }
  const restoreHost = process.env.DIANDI_TEST_D4_HOST === "1";
  if (restoreHost) await checkpoint("backup-old-host", aOld.reply);
  await checkpoint("stop-host");

  const eraseBody = { mode: "erase", targets: { source_ids: [sourceA] }, reason_code: "user_requested" };
  const wrongErase = await env.memory("/v1/forget", controls.b.erase, eraseBody, "d3-wrong-erase");
  assert.ok([403, 404].includes(wrongErase.status), JSON.stringify(wrongErase.body));
  const wrongCleanupRead = await prepare(cleanup.a, alice.self_subject_id, "cleanup-only");
  assert.ok([401, 403, 404].includes(wrongCleanupRead.status), JSON.stringify(wrongCleanupRead.body));
  assert.deepEqual(await memoryAmount(sourceA, aEvent.memory_operation_id, "631"), { revisions: 1, inbox: 1 });

  const erase = await env.memory("/v1/forget", controls.a.erase, eraseBody, "d3-erase");
  assert.equal(erase.status, 200, JSON.stringify(erase.body));
  assert.equal(erase.body.status, "applied");
  assert.equal(erase.body.local_enforced, true);
  assert.equal(erase.body.external_business_data_deleted, false);
  const eraseOperation = erase.body.operation_id;
  const pending = await cleanupProgress(eraseOperation, controls.a.erase);
  assert.equal(pending.status, "pending");
  assert.equal(pending.required_consumers, erasedConsumers);
  assert.equal(pending.acknowledged_consumers, 0);
  assert.deepEqual(await memoryAmount(sourceA, aEvent.memory_operation_id, "631"), { revisions: 0, inbox: 0 });
  const { rows: consumers } = await env.memoryAudit.query("SELECT initial_cursor FROM lifecycle_consumers WHERE consumer_id=$1", [aOld.reply.sessionId]);
  assert.equal(consumers.length, 1);
  const feed = "/v1/changes?" + new URLSearchParams({ consumer_id: aOld.reply.sessionId, cursor: consumers[0]!.initial_cursor });
  const foreignCleanup = await env.memory(feed, cleanup.b, undefined, undefined,
    { "x-diandi-expected-tenant": bob.tenant_id, "x-diandi-expected-owner": bob.owner_id });
  assert.ok([403, 404].includes(foreignCleanup.status), JSON.stringify(foreignCleanup.body));
  assert.equal(JSON.stringify(foreignCleanup.body).includes(sourceA), false);

  await env.stopMemory();
  await env.restartMemory();
  await env.restartProduct();
  await unchanged(aRecord, owner);
  await noOldFeedback(aOld.completed, "d3-before-erase", owner, aOld.reply);
  if (aAmountAnswer) await noOldFeedback(aAmountAnswer.completed, "d8-before-erase-amount", owner, aAmountAnswer.reply);
  const replayedErase = await env.memory("/v1/forget", controls.a.erase, eraseBody, "d3-erase");
  assert.equal(replayedErase.status, 200);
  assert.equal(replayedErase.body.operation_id, eraseOperation);
  assert.equal((await cleanupProgress(eraseOperation, controls.a.erase)).status, "pending");
  const replayedImport = await env.memory("/v1/sources:upsert", env.memoryTokens.importA, aEvent.document, aEvent.event_id);
  assert.ok([200, 202].includes(replayedImport.status), JSON.stringify(replayedImport.body));
  assert.equal(replayedImport.body.operation_id, aEvent.memory_operation_id);
  assert.deepEqual(await memoryAmount(sourceA, aEvent.memory_operation_id, "631"), { revisions: 0, inbox: 0 });
  const afterEraseEvidence = await env.memory("/v1/evidence:batchGet", controls.a.erase, {
    refs: [{ kind: "source", id: sourceA, version: 1 }], projection: "structured",
  });
  assert.equal(afterEraseEvidence.status, 200);
  assert.equal(afterEraseEvidence.body.results[0].status, "NOT_FOUND_OR_NOT_VISIBLE");
  assert.equal(afterEraseEvidence.body.results[0].content, undefined);

  await checkpoint("pause-ack");
  await checkpoint("restart-host");
  await checkpoint("verify-cleaned", aOld.reply);
  assert.equal((await cleanupProgress(eraseOperation, controls.a.erase)).status, "pending");
  await checkpoint("stop-host");
  await checkpoint("restart-host");
  await checkpoint("resume-ack");
  await acknowledged(eraseOperation, controls.a.erase, erasedConsumers);
  await checkpoint("verify-cleaned", aOld.reply);
  if (restoreHost) {
    await checkpoint("restore-old-host", aOld.reply);
    // Reads must already be protected while background re-scrubbing is still paused.
    const beforeScrub = await noOldFeedback(aOld.completed, "d3-before-erase", owner, aOld.reply);
    assert.equal(beforeScrub.feedback.status, "failed");
    await checkpoint("resume-changes");
    await checkpoint("verify-cleaned", aOld.reply);
    await acknowledged(eraseOperation, controls.a.erase);
    await unchanged(aRecord, owner);
  }
  assert.equal((await noOldFeedback(aOld.completed, "d3-before-erase", owner, aOld.reply)).feedback.status, "failed");
  if (aAmountAnswer) {
    await checkpoint("verify-cleaned", aAmountAnswer.reply);
    const readback = await noOldFeedback(aAmountAnswer.completed, "d8-before-erase-amount", owner, aAmountAnswer.reply);
    assert.equal(readback.feedback.status, "failed");
  }
  const aAfter = await feedback("d3-after-erase", owner, alice.owner_id, "459", "diandi004-a-after-erase");
  const stillOriginal = await applied(aRecord);
  assert.deepEqual(stillOriginal.document, aEvent.document);
  assert.equal(stillOriginal.payload_hash, aEvent.payload_hash);

  const bRecord = await result("d3-record-b", other, "752", false);
  const bEvent = await applied(bRecord);
  const dateQuery = h5 ? "找出 2026年11月24日的饮水记录" : undefined;
  const bOld = await feedback("d3-before-revoke", other, bob.owner_id, "514", "diandi004-b-before-revoke", dateQuery, sameDayLater);
  await checkpoint("stop-host");
  const grantId = createHash("sha256").update(env.memoryTokens.readB).digest("hex").slice(0, 16);
  const revokeBody = { grant_id: grantId, expected_policy_epoch: 1, status: "revoked" };
  const revokeScope = { "x-diandi-expected-tenant": bob.tenant_id, "x-diandi-expected-owner": bob.owner_id };
  const wrongRevoke = await env.memory("/v1/access:apply", controls.a.access, revokeBody, "d3-wrong-revoke", revokeScope);
  assert.ok([403, 404].includes(wrongRevoke.status), JSON.stringify(wrongRevoke.body));
  const revoke = await env.memory("/v1/access:apply", controls.b.access, revokeBody, "d3-revoke", revokeScope);
  assert.equal(revoke.status, 200, JSON.stringify(revoke.body));
  assert.equal(revoke.body.status, "revoked");
  assert.equal(revoke.body.policy_epoch, 2);
  const revokeOperation = revoke.body.operation_id;
  assert.equal((await cleanupProgress(revokeOperation, controls.b.erase)).status, "pending");
  await env.stopMemory();
  await env.restartMemory();
  const staleGrant = await prepare(env.memoryTokens.readB, bob.self_subject_id, "revoked");
  assert.equal(staleGrant.status, 403, JSON.stringify(staleGrant.body));
  assert.equal(staleGrant.body.error.code, "GRANT_REVOKED");
  await unchanged(bRecord, other);
  await checkpoint("restart-host");
  await acknowledged(revokeOperation, controls.b.erase);
  await checkpoint("verify-cleaned", bOld.reply);
  assert.equal((await noOldFeedback(bOld.completed, "d3-before-revoke", other, bOld.reply)).feedback.status, "failed");
  const deniedReplay = await result("d3-before-revoke", other, "514", true, dateQuery, sameDayLater);
  assert.deepEqual(deniedReplay.receipt, bOld.completed.receipt);
  assert.notEqual(deniedReplay.feedback.status, "completed");
  assert.deepEqual(await result("d3-after-erase", owner), aAfter.completed);
  assert.deepEqual(await memoryAmount(bEvent.document.source_id, bEvent.memory_operation_id, "752"), { revisions: 1, inbox: 1 });
  await unchanged(aRecord, owner);
  await unchanged(bRecord, other);

  async function verifyAbstentions() {
    const eraser = controls?.a.erase;
    assert.ok(h5 && answerEvaluation && eraser && aAmountAnswer);
    // The product's normal drink API always supplies a timestamp. Import one legitimate
    // legacy source with unknown occurrence through the registered Memory stream.
    const unknownSource = randomUUID();
    const eventId = randomUUID();
    const { rows: streamRows } = await env.productOwner.query(`UPDATE record_streams
      SET last_sequence=last_sequence+1 WHERE tenant_id=$1 AND owner_id=$2
      RETURNING last_sequence`, [alice.tenant_id, alice.owner_id]);
    assert.equal(streamRows.length, 1);
    const legacyDocument = {
      source_id: unknownSource, source_group_id: randomUUID(), about_entity_id: alice.self_subject_id,
      source_kind: "external_record", mode: "ordered_import", authority_kind: "external_committed", lifecycle: "active",
      domains: ["hydration"], timezone: drink.timezone, recorded_at: "2026-11-28T08:20:00-08:00",
      occurred: { time_precision: "unknown", timezone: drink.timezone },
      content: { structured: { schema_id: "hydration.beverage", schema_version: 1,
        data: { value: "912", unit: "ml", beverage_kind: "water" } } },
      external_record_ref: { system_id: "diandi-record-service", record_id: randomUUID(), external_version: "1" },
      upstream_change: { stream_id: alice.stream, stream_seq: Number(streamRows[0]!.last_sequence), event_id: eventId },
    };
    const imported = await env.memory("/v1/sources:upsert", env.memoryTokens.importA, legacyDocument, eventId);
    assert.ok([200, 202].includes(imported.status), JSON.stringify(imported.body));
    await eventually(async () => {
      const status = await env.memory(`/v1/operations/${imported.body.operation_id}`, env.memoryTokens.importA);
      assert.equal(status.status, 200);
      return status.body.status === "applied";
    });
    const first = await applied(await result("d9-two-candidates-first", owner, "913", false, undefined, "2026-11-26T11:00:00-08:00"));
    const second = await applied(await result("d9-two-candidates-second", owner, "913", false, undefined, "2026-11-27T15:00:00-08:00"));
    const abstention = "无法确定。";
    const queryAt = "2026-11-29T17:00:00-08:00";
    const messages = {
      noEvidence: "之前那次 0.911 升是什么时候？",
      missingOccurrence: "之前那次 0.912 升是什么时候？",
      twoCandidates: "之前那次 0.913 升是什么时候？",
    };
    const empty = await feedback("d9-no-evidence", owner, alice.owner_id, "470", abstention, messages.noEvidence, queryAt);
    const missing = await feedback("d9-missing-occurrence", owner, alice.owner_id, "471", abstention, messages.missingOccurrence, queryAt);
    const multiple = await feedback("d9-ambiguous", owner, alice.owner_id, "472", abstention, messages.twoCandidates, queryAt);
    assert.deepEqual(await result("d9-no-evidence", owner), empty.completed);
    assert.deepEqual(await result("d9-missing-occurrence", owner), missing.completed);
    assert.deepEqual(await result("d9-ambiguous", owner), multiple.completed);

    const eraseUnknown = await env.memory("/v1/forget", eraser, {
      mode: "erase", targets: { source_ids: [unknownSource] }, reason_code: "user_requested",
    }, "d9-erase-missing-occurrence-source");
    assert.equal(eraseUnknown.status, 200, JSON.stringify(eraseUnknown.body));
    // Source erasure advances the owner's policy and schedules cleanup for every scoped consumer.
    const expectedConsumers = [aOld, aAmountAnswer, aAfter, empty, missing, multiple].map(item => item.reply.sessionId).sort();
    const { rows: notifications } = await env.memoryAudit.query<{ consumer_id: string }>(`SELECT consumer_id FROM lifecycle_changes
      WHERE tenant_id=$1 AND owner_id=$2 AND operation_id=$3 ORDER BY consumer_id`,
    [alice.tenant_id, alice.owner_id, eraseUnknown.body.operation_id]);
    assert.deepEqual(notifications.map(item => item.consumer_id), expectedConsumers);
    await acknowledged(eraseUnknown.body.operation_id, eraser, expectedConsumers.length);
    await checkpoint("verify-cleaned", missing.reply);
    assert.equal((await noOldFeedback(missing.completed, "d9-missing-occurrence", owner, missing.reply)).feedback.status, "failed");

    return {
      messages,
      unknownSource,
      ambiguousSources: [first.document.source_id, second.document.source_id],
      abstentions: 3,
      receiptsPreserved: true,
      erasedAbstentionUnreadable: true,
    };
  }

  const abstentionEvidence = answerAbstention ? await verifyAbstentions() : undefined;

  if (h5) assert.ok(foreign && aOld.current && bOld.current);
  console.log("DIANDI-004 evidence " + JSON.stringify({
    DIANDI006: { queryReplayPreserved: true, changedOrMissingQueryRejected: true, distractorSourceId: distractor.document.source_id },
    ...(h5 && foreign && aOld.current && bOld.current ? { DIANDI007: {
      unitSourceId: sourceA, dateSourceId: bEvent.document.source_id, foreignSourceId: foreign.document.source_id,
      currentUnitSourceId: aOld.current.sourceId, currentDateSourceId: bOld.current.sourceId,
      currentInputExclusionVerified: true, oldFeedbackHiddenAfterErase: true, oldFeedbackHiddenAfterRevoke: true,
    } } : {}),
    ...(aAmountAnswer?.current ? { DIANDI008: { amountQuerySourceId: aAmountAnswer.current.sourceId,
      historySourceId: sourceA, timeQueryHistoryFeedbackHidden: true, amountQueryHistoryFeedbackHidden: true } } : {}),
    ...(abstentionEvidence ? { DIANDI009: abstentionEvidence } : {}),
    AC01: { eraseOperation, sourceId: sourceA, snapshotPurged: true, originalImportReplayed: true, originalReceiptPreserved: true },
    AC02: { revokeOperation, sourceId: bEvent.document.source_id, priorGrantRejected: true, distinctOwnerStillReadable: true },
    AC03: { eraseSession: aOld.reply.sessionId, revokeSession: bOld.reply.sessionId, durableScrubsChecked: true },
    AC04: { memoryRestarted: true, productRestarted: true, cleanupPendingBeforeAcknowledgement: true,
      recoveredAckAfterSecondHostRestart: true, originalReceiptsUnchanged: true },
  }));
});
