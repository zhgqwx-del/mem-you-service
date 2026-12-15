import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { checkpoint } from "./diandi-checkpoint.ts";
import { environment, eventually } from "./fixture.ts";
import { startRecordH5 } from "./h5-fixture.ts";
import { alice, bob } from "./issuer.ts";

type Account = "a" | "b";
type Route = "h5_save" | "h5_history_feedback" | "weight_save_correct_review";
type Receipt = { status: "committed"; operation_id: string; record_id: string; record_version: number };
type Feedback = { receipt: Receipt; feedback: { status: string; text?: string } };
type Outbox = { memory_operation_id: string | null; applied_at: Date | null; source_id: string; version: string };
type Observation = { index: number; route: Route; account: Account; launchLagMs: number };
type Completed = Observation & { initialMs: number; terminalMs: number; mirrorMs: number; receipts: Receipt[] };
type Sample = Completed | (Observation & { error: string });

const routes: readonly Route[] = ["h5_save", "h5_history_feedback", "h5_save", "weight_save_correct_review", "h5_save", "h5_history_feedback"];
const intervalMs = 500;
const seedAmount = { a: "731", b: "843" };
const timezone = "America/Los_Angeles";
const historyOccurredAt = "2026-11-24T14:30:00-08:00";
const metrics = ["launchLagMs", "initialMs", "terminalMs", "mirrorMs"] as const;

function summary(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  function percentile(p: number) {
    return sorted.length === 0 ? null : Math.round(sorted[Math.ceil(p * sorted.length) - 1]! * 100) / 100;
  }
  return { count: sorted.length, p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99), max: percentile(1) };
}

function workload(index: number) {
  const route = routes[index % routes.length]!;
  const account: Account = (index + Math.floor(index / routes.length)) % 2 === 0 ? "a" : "b";
  return { index, route, account };
}

function drinkRequest(amount: string, requested: boolean, historyQuery?: string) {
  return { amount, requested, occurred_at: "2026-11-26T18:00:00-08:00", timezone,
    ...(historyQuery === undefined ? {} : { history_query: historyQuery }) };
}

test("DIANDI-021 exercises real H5 and weight product throughput through Agent and Memory", { timeout: 800_000 }, async t => {
  const profile = process.env.DIANDI021_PROFILE;
  assert.ok(profile === "smoke" || profile === "formal", "Set DIANDI021_PROFILE to smoke or formal");
  const reply = process.env.DIANDI021_REPLY;
  assert.ok(reply, "Run DIANDI-021 from the adjacent Agent worktree with FakeVendor configured");
  const { baseUrl, serviceApiKey, id, version, signingKey } = JSON.parse(process.env.DIANDI_TEST_AGENT ?? "");
  const { readers, cleanup } = JSON.parse(process.env.DIANDI_TEST_D3_JSON ?? "");
  const env = await environment(t, {
    origin: baseUrl, tenantId: alice.tenant_id, apiKey: serviceApiKey, id, version, historySigningKey: signingKey,
  }, readers, { agentId: id, cleanup, domains: ["hydration", "health.weight"] });
  assert.ok(env.lifecycleControls);
  const controls = env.lifecycleControls;
  await checkpoint({ kind: "memory", value: env.memoryUrl, roles: env.memoryRoles() }, 20_000);
  const wasOutboxBlocked = await env.startWorker();

  const exp = Math.floor(Date.now() / 1_000) + 900;
  const tokens = { a: env.issuer.token(alice.subject, { exp }), b: env.issuer.token(bob.subject, { exp }) };
  const h5Options = { baseUrl, serviceApiKey, id, version, productUrl: env.productUrl };
  const h5 = {
    a: await startRecordH5(t, { ...h5Options, ownerId: alice.owner_id, productToken: tokens.a }),
    b: await startRecordH5(t, { ...h5Options, ownerId: bob.owner_id, productToken: tokens.b }),
  };
  const browser = { a: await h5.a.browser(), b: await h5.b.browser() };
  assert.notEqual(browser.a.recordScope, browser.b.recordScope);

  async function h5Result(account: Account, key: string, body?: object) {
    const response = await browser[account].call(body === undefined ? "GET" : "POST", key, body);
    const result = await h5[account].result(response) as Feedback;
    assert.equal(result.receipt.status, "committed");
    return result;
  }

  async function outbox(receipt: Receipt) {
    return eventually(async () => {
      const rows = (await env.productAudit.query<Outbox>(`SELECT memory_operation_id, applied_at,
          document->>'source_id' AS source_id, document#>>'{external_record_ref,external_version}' AS version
        FROM record_outbox WHERE record_id=$1 AND document#>>'{external_record_ref,external_version}'=$2`,
      [receipt.record_id, String(receipt.record_version)])).rows;
      assert.ok(rows.length <= 1, "A product version has more than one outbox event");
      const event = rows[0];
      return event?.applied_at && event.memory_operation_id ? event : undefined;
    }, 20_000);
  }

  const seedKeys = { a: randomUUID(), b: randomUUID() };
  const seed = { a: await h5Result("a", seedKeys.a, { ...drinkRequest(seedAmount.a, false), occurred_at: historyOccurredAt }),
    b: await h5Result("b", seedKeys.b, { ...drinkRequest(seedAmount.b, false), occurred_at: historyOccurredAt }) };
  for (const saved of Object.values(seed)) assert.equal(saved.feedback.status, "skipped");
  const [historyA, historyB] = await Promise.all([outbox(seed.a.receipt), outbox(seed.b.receipt)]);
  assert.notEqual(historyA.source_id, historyB.source_id);

  const operations = "/v1/record-operations";
  async function submit(account: Account, input: object) {
    const saved = await env.record(operations, tokens[account], input, randomUUID());
    assert.equal(saved.status, 201, "RecordService rejected a product write");
    assert.equal(saved.body.status, "committed");
    return saved.body as Receipt;
  }

  async function exercise(observation: Observation, planned: number): Promise<Completed> {
    const { account, route, index } = observation;
    const key = randomUUID();
    if (route !== "weight_save_correct_review") {
      const feedback = route === "h5_history_feedback";
      const query = feedback ? `找一下之前 0.${seedAmount[account]} 升的饮水记录` : undefined;
      const amount = (account === "a" ? 300 : 450) + index % 140;
      const initial = await h5Result(account, key, drinkRequest(String(amount), feedback, query));
      const initialMs = performance.now() - planned;
      const mirrorAt = outbox(initial.receipt).then(() => performance.now() - planned);
      const outcome = (async () => {
        if (!feedback) {
          assert.equal(initial.feedback.status, "skipped");
          return initialMs;
        }
        const completed = initial.feedback.status === "completed" ? initial : await eventually(async () => {
          const current = await h5Result(account, key);
          assert.ok(current.feedback.status === "pending" || current.feedback.status === "completed", "H5 feedback failed");
          return current.feedback.status === "completed" ? current : undefined;
        }, 20_000);
        assert.deepEqual(completed.receipt, initial.receipt);
        assert.equal(completed.feedback.text, reply);
        return performance.now() - planned;
      })();
      const [terminalMs, mirrorMs] = await Promise.all([outcome, mirrorAt]);
      return { ...observation, initialMs, terminalMs, mirrorMs, receipts: [initial.receipt] };
    }

    const original = await submit(account, { kind: "confirmed_weight", value: "65", unit: "kg",
      occurred_at: historyOccurredAt, timezone });
    assert.equal(original.record_version, 1);
    const initialMs = performance.now() - planned;
    const corrected = await submit(account, { kind: "corrected_weight", record_id: original.record_id,
      expected_record_version: original.record_version, value: "64.5", unit: "kg" });
    assert.equal(corrected.record_id, original.record_id);
    assert.equal(corrected.record_version, 2);
    const [oldSource, currentSource] = await Promise.all([outbox(original), outbox(corrected)]);
    assert.equal(oldSource.source_id, currentSource.source_id);
    assert.equal(currentSource.version, "2");
    const mirrorMs = performance.now() - planned;
    const reviewPath = "/v1/weight-feedback/" + key;
    const initialReview = await env.record(reviewPath, tokens[account], { record_id: corrected.record_id, record_version: 2 });
    assert.equal(initialReview.status, 200, "RecordService rejected a version-pinned weight review");
    const completed = initialReview.body.feedback.status === "completed" ? initialReview.body : await eventually(async () => {
      const review = await env.record(reviewPath, tokens[account]);
      assert.equal(review.status, 200);
      assert.ok(review.body.feedback.status === "pending" || review.body.feedback.status === "completed", "Weight review failed");
      return review.body.feedback.status === "completed" ? review.body : undefined;
    }, 20_000);
    assert.deepEqual(completed.receipt, corrected);
    assert.equal(completed.record.value, "64.5");
    assert.equal(completed.feedback.text, reply);
    return { ...observation, initialMs, terminalMs: performance.now() - planned, mirrorMs, receipts: [original, corrected] };
  }

  async function phase(name: string, count: number, offset: number) {
    const start = performance.now();
    const plan = Array.from({ length: count }, (_, index) => ({ ...workload(offset + index), plannedMs: index * intervalMs }));
    const planSha256 = createHash("sha256").update(JSON.stringify(plan)).digest("hex");
    const tasks: Promise<Sample>[] = [];
    for (const item of plan) {
      const due = start + item.plannedMs;
      const remaining = due - performance.now();
      if (remaining > 0) await delay(remaining);
      const { index, route, account } = item;
      const observation = { index, route, account, launchLagMs: Math.max(0, performance.now() - due) };
      tasks.push(exercise(observation, due).catch((error: unknown) => ({ ...observation,
        error: error instanceof Error ? error.message : String(error) })));
      if ((index - offset + 1) % 120 === 0) {
        console.log("DIANDI-021 product progress " + JSON.stringify({ phase: name, scheduled: index - offset + 1, planned: count }));
      }
    }
    const windowMs = count * intervalMs;
    const through = start + windowMs - performance.now();
    if (through > 0) await delay(through);
    const samples = await Promise.all(tasks);
    const failed = samples.filter(sample => "error" in sample);
    const completed = samples.filter(sample => "receipts" in sample);
    const completedWithinWindow = completed.filter(sample => sample.terminalMs <= windowMs - (sample.index - offset) * intervalMs).length;
    const report = { name, windowMs, scheduled: count, arrived: samples.length, completed: completed.length,
      completedWithinWindow, completedWithinWindowOpsPerSecond: completedWithinWindow * 1_000 / windowMs,
      actualElapsedMs: Math.round(performance.now() - start), plannedOpsPerSecond: 1_000 / intervalMs, planSha256,
      errors: failed.length, firstErrors: failed.slice(0, 8),
      byRoute: Object.fromEntries([...new Set(routes)].map(route => {
        const group = completed.filter(sample => sample.route === route);
        return [route, { completed: group.length, ...Object.fromEntries(metrics.map(metric => [metric, summary(group.map(row => row[metric]))])) }];
      })) };
    console.log("DIANDI-021 product phase " + JSON.stringify(report));
    assert.equal(report.errors, 0, `${name} product requests failed`);
    assert.equal(report.completed, count);
    return { completed, report };
  }

  const warmCount = profile === "formal" ? 120 : 6;
  const measuredCount = profile === "formal" ? 1_200 : 18;
  const warm = await phase("warm", warmCount, 0);
  const measured = await phase("measured", measuredCount, warmCount);
  const receipts = [seed.a.receipt, seed.b.receipt, ...[...warm.completed, ...measured.completed].flatMap(sample => sample.receipts)];
  const counts = await env.productCounts();
  const outboxAudit = (await env.productAudit.query<{ applied: number; distinct_operations: number }>(`SELECT
    count(*) FILTER (WHERE applied_at IS NOT NULL)::int AS applied,
    count(DISTINCT memory_operation_id)::int AS distinct_operations FROM record_outbox`)).rows[0];
  assert.equal(counts.operations, receipts.length);
  assert.equal(counts.receipts, receipts.length);
  assert.equal(counts.records, warmCount + measuredCount + 2);
  assert.equal(counts.outbox, receipts.length);
  assert.deepEqual(outboxAudit, { applied: receipts.length, distinct_operations: receipts.length });
  assert.equal(new Set(receipts.map(item => item.operation_id)).size, receipts.length);
  assert.equal(wasOutboxBlocked(), false, "An outbox stream remains blocked after the workload");

  const aReplay = await h5Result("a", seedKeys.a, { ...drinkRequest(seedAmount.a, false), occurred_at: historyOccurredAt });
  assert.deepEqual(aReplay.receipt, seed.a.receipt);
  const foreignRead = await browser.b.call("GET", seedKeys.a);
  assert.equal(foreignRead.status, 404);
  const foreignText = await foreignRead.text();
  h5.b.assertPrivate(foreignText);
  assert.ok(!foreignText.includes(seed.a.receipt.record_id));
  const corrected = measured.completed.find(row => row.route === "weight_save_correct_review")!;
  const correctedReceipt = corrected.receipts[1]!;
  const other: Account = corrected.account === "a" ? "b" : "a";
  assert.equal((await env.record("/v1/records/" + correctedReceipt.record_id, tokens[other])).status, 404);
  const pinned = await outbox(correctedReceipt);
  const readPinned = (account: Account, version: number) => env.memory("/v1/evidence:batchGet", controls[account].erase,
    { refs: [{ kind: "source", id: pinned.source_id, version }], projection: "structured" });
  const stale = await readPinned(corrected.account, 1);
  assert.equal(stale.status, 200);
  assert.equal(stale.body.results[0].status, "STALE_REFERENCE");
  assert.equal(stale.body.results[0].content, undefined);
  const current = await readPinned(corrected.account, 2);
  assert.equal(current.status, 200);
  assert.equal(current.body.results[0].content.structured.data.value, "64.5");
  const foreign = await readPinned(other, 2);
  assert.equal(foreign.status, 200);
  assert.equal(foreign.body.results[0].status, "NOT_FOUND_OR_NOT_VISIBLE");
  assert.equal(foreign.body.results[0].content, undefined);

  const browserPath = process.env.DIANDI021_BROWSER;
  let browserReview: { feedbackCalls?: number } | undefined;
  if (browserPath) {
    const { reviewProductBrowser } = await import(pathToFileURL(browserPath).href);
    browserReview = await reviewProductBrowser({ h5: h5.a, otherH5: h5.b, playwrightPath: process.env.DIANDI021_PLAYWRIGHT, reply });
  }
  const providerCallsExpected = [...warm.completed, ...measured.completed].filter(sample => sample.route !== "h5_save").length
    + (browserReview?.feedbackCalls ?? 0);
  console.log("DIANDI-021 evidence " + JSON.stringify({ profile, warm: warm.report, measured: measured.report,
    historySourceIds: { a: historyA.source_id, b: historyB.source_id }, providerCallsExpected, productCounts: counts, outboxAudit,
    roles: env.memoryRoles(),
    sameReceiptRepeated: true, crossAccountReadsDenied: 3, exactCurrentWeightVersion: 2, oldWeightBodyReturned: 0, browserReview }));
});
