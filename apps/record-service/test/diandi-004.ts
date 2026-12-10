import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { environment, eventually } from "./fixture.ts";
import { alice, bob, drink } from "./issuer.ts";

type Reply = { sessionId: string; turnId: string; marker: string; ownerId: string };
type ProductResult = {
  receipt: { status: string; record_id: string; operation_id: string; record_version: number };
  record: { amount: string };
  feedback: { status: string; sessionId?: string; turnId?: string; text?: string };
};

async function checkpoint(kind: string, fields?: { value: string } | Reply) {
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

  const drinkBody = (amount: string, requested: boolean, historyQuery?: string) => ({
    amount, requested, occurred_at: drink.occurred_at, timezone: drink.timezone,
    ...(historyQuery === undefined ? {} : { history_query: historyQuery }),
  });

  async function result(key: string, productToken: string, amount?: string, requested = true, historyQuery?: string): Promise<ProductResult> {
    const body = amount === undefined ? undefined : drinkBody(amount, requested, historyQuery);
    const response = await env.record("/v1/drink-feedback/" + key, productToken, body);
    assert.equal(response.status, 200, `RecordService request ${key}`);
    assert.equal(response.body.receipt.status, "committed");
    return response.body as ProductResult;
  }

  async function feedback(key: string, productToken: string, ownerId: string, amount: string, marker: string, historyQuery?: string) {
    const submitted = await result(key, productToken, amount, true, historyQuery);
    const completed = await eventually(async () => {
      const current = await result(key, productToken);
      return current.feedback.status === "completed" ? current : undefined;
    }, 12_000);
    assert.deepEqual(completed.receipt, submitted.receipt);
    assert.equal(completed.feedback.text, marker);
    const { sessionId, turnId } = completed.feedback;
    assert.ok(sessionId && turnId);
    await checkpoint("owner-session", { value: sessionId });
    return { completed, reply: { sessionId, turnId, marker, ownerId } };
  }

  async function applied(original: ProductResult) {
    return eventually(async () => {
      const rows = (await env.productAudit.query("SELECT * FROM record_outbox WHERE record_id=$1", [original.receipt.record_id])).rows;
      assert.equal(rows.length, 1);
      const event = rows[0];
      return event.applied_at && event;
    });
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

  async function acknowledged(operation: string, token: string) {
    const progress = await eventually(async () => {
      const entry = await cleanupProgress(operation, token);
      return entry?.status === "completed" ? entry : undefined;
    }, 20_000);
    assert.equal(progress.required_consumers, 1);
    assert.equal(progress.acknowledged_consumers, 1);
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
  const distractor = await applied(await result("d6-distractor-a", owner, "832", false));
  const historyQuery = "找一下之前 0.631 升的饮水记录";
  const aOld = await feedback("d3-before-erase", owner, alice.owner_id, "432", "diandi004-a-before-erase", historyQuery);
  assert.deepEqual(await result("d3-before-erase", owner, "432", true, historyQuery), aOld.completed);
  for (const query of ["找一下之前 0.832 升的饮水记录", undefined]) {
    const conflict = await env.record("/v1/drink-feedback/d3-before-erase", owner, drinkBody("432", true, query));
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.error.code, "IDEMPOTENCY_CONFLICT");
  }
  for (const body of [drinkBody("432", false, historyQuery), drinkBody("432", true, "水".repeat(1_366))]) {
    const malformed = await env.record("/v1/drink-feedback/d6-invalid-query", owner, body);
    assert.equal(malformed.status, 400);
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
  assert.equal(pending.required_consumers, 1);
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
  await acknowledged(eraseOperation, controls.a.erase);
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
  const aAfter = await feedback("d3-after-erase", owner, alice.owner_id, "459", "diandi004-a-after-erase");
  const stillOriginal = await applied(aRecord);
  assert.deepEqual(stillOriginal.document, aEvent.document);
  assert.equal(stillOriginal.payload_hash, aEvent.payload_hash);

  const bRecord = await result("d3-record-b", other, "752", false);
  const bEvent = await applied(bRecord);
  const bOld = await feedback("d3-before-revoke", other, bob.owner_id, "514", "diandi004-b-before-revoke");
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
  const deniedReplay = await result("d3-before-revoke", other, "514");
  assert.deepEqual(deniedReplay.receipt, bOld.completed.receipt);
  assert.notEqual(deniedReplay.feedback.status, "completed");
  assert.deepEqual(await result("d3-after-erase", owner), aAfter.completed);
  assert.deepEqual(await memoryAmount(bEvent.document.source_id, bEvent.memory_operation_id, "752"), { revisions: 1, inbox: 1 });
  await unchanged(aRecord, owner);
  await unchanged(bRecord, other);

  console.log("DIANDI-004 evidence " + JSON.stringify({
    DIANDI006: { queryReplayPreserved: true, changedOrMissingQueryRejected: true, distractorSourceId: distractor.document.source_id },
    AC01: { eraseOperation, sourceId: sourceA, snapshotPurged: true, originalImportReplayed: true, originalReceiptPreserved: true },
    AC02: { revokeOperation, sourceId: bEvent.document.source_id, priorGrantRejected: true, distinctOwnerStillReadable: true },
    AC03: { eraseSession: aOld.reply.sessionId, revokeSession: bOld.reply.sessionId, durableScrubsChecked: true },
    AC04: { memoryRestarted: true, productRestarted: true, cleanupPendingBeforeAcknowledgement: true,
      recoveredAckAfterSecondHostRestart: true, originalReceiptsUnchanged: true },
  }));
});
