import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { arch, cpus, loadavg, platform, release, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { connectDatabase, migrateDatabase } from "../../src/db.ts";
import { startMemoryServer } from "../../src/main.ts";
import { rebuildRetrievalIndex } from "../../src/retrieval-index.ts";
import { agent, anchorId, externalSystem, hydration, input, owners, preload, seed, sourceId, tenant,
  type Owner } from "./capacity-data.ts";
import { launchMemoryProcess } from "./memory-process.ts";

const standard = { warmupSeconds: 300, formalSeconds: 600, coldRounds: 20 };

function setting(name: string, fallback: number) {
  const value = Number(process.env[name] ?? fallback);
  assert(Number.isInteger(value) && value >= 0 && value <= 1_200, "Invalid capacity setting " + name);
  return value;
}
const config = {
  warmupSeconds: setting("D4_CAP_WARMUP_S", standard.warmupSeconds),
  formalSeconds: setting("D4_CAP_DURATION_S", standard.formalSeconds),
  coldRounds: setting("D4_CAP_COLD_ROUNDS", standard.coldRounds),
};
assert(config.formalSeconds > 0, "Capacity formal duration must be positive");
const managed = process.env.D4_CAP_MANAGED_INDEX === "1";
const split = process.env.D4_CAP_SEPARATE_IMPORT === "1";
const queryText = managed ? "查一下容量验证的饮水记录。" : "最近一次饮水记录是多少？";
let generation: Awaited<ReturnType<typeof rebuildRetrievalIndex>> | undefined;
const managedReads: Record<string, { verified: number; mismatched: number }> = {};

type Http = { status: number; body: Record<string, unknown> };
type Sample = { at: number; status: number; outcome: string; queueMs: number; timeMs: number; totalMs: number; pool: Owner["pool"]; cold: boolean };
type Plan = { at: number; owner: Owner; kind: "prepare" | "sync_new" | "sync_revise" | "ordered_import" | "erase"; index: number; cold: boolean };

const paths = {
  prepare: "/v1/context:prepare", register: "/v1/consumers:register", validate: "/v1/bundles:validate",
  source: "/v1/sources:upsert", erase: "/v1/forget",
};
const capabilities = ["before_turn", "before_model_step", "before_response", "clear_context", "invalidate_cache", "change_ack", "persist_tool_receipts"];

function makePlans(phase: "warmup" | "formal", seconds: number): Plan[] {
  let state = seed ^ (phase === "warmup" ? 1 : 2);
  function random(size: number) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor(state / 4_294_967_296 * size);
  }
  // Fix counts over each block, shuffling the order before opening arrivals.
  function readSlots() {
    const slots = [...Array.from({ length: 18 }, () => 0), phase === "warmup" ? 0 : 1, 2];
    for (let index = slots.length - 1; index > 0; index--) {
      const swap = random(index + 1);
      [slots[index], slots[swap]] = [slots[swap]!, slots[index]!];
    }
    return slots;
  }
  let slots: number[] = [];
  const coldSeen = new Set<string>();
  const reads = Array.from({ length: 5 * seconds }, (_, index): Plan => {
    if (index % 20 === 0) slots = readSlots();
    const pool = slots[index % 20]!;
    const owner = pool === 0 ? owners[random(95)]! : pool === 1 ? owners[95 + random(5)]! : owners[100 + random(2)]!;
    const cold = owner.pool === "reserved" && !coldSeen.has(owner.id);
    if (cold) coldSeen.add(owner.id);
    return { index, at: index * 200, owner, kind: "prepare", cold };
  });
  const writes = Array.from({ length: 2 * seconds }, (_, index): Plan => {
    const owner = random(20) === 0 ? owners[100 + random(2)]! : owners[random(95)]!;
    const slot = index % 40;
    const kind = slot === 37 ? "erase" : slot === 36 ? "ordered_import" : slot === 17 || slot === 38 ? "sync_revise" : "sync_new";
    return { index, at: index * 500, owner, kind, cold: false };
  });
  return [...reads, ...writes].sort((a, b) => a.at - b.at);
}

const measurements = new Map<string, Sample[]>();
let phase = "";
let origin = "";
let wrongOwner = 0;
const revisions = new Map<string, number>();
const sequences = new Map<string, number>();
const erasedOrdinals = new Map<string, number>();
const phaseTimings: Record<string, object> = {};

function record(name: string, sample: Sample) {
  const key = phase + "/" + name;
  let rows = measurements.get(key);
  if (!rows) {
    rows = [];
    measurements.set(key, rows);
  }
  rows.push(sample);
}
function outcome(result: Http) {
  const error = result.body.error as { code?: string } | undefined;
  const validation = (result.body.results as { status?: string }[] | undefined)?.[0]?.status;
  return String(error?.code ?? result.body.result_status ?? validation ?? result.body.status ?? result.status);
}
async function call(
  name: string, path: string, owner: Owner, token: string, scheduled: number,
  options: { data?: object; key?: string; cold?: boolean } = {},
) {
  const started = performance.now();
  let result: Http;
  try {
    const response = await fetch(origin + path, {
      method: options.data === undefined ? "GET" : "POST",
      headers: { authorization: "Bearer " + token, ...(options.data ? { "content-type": "application/json" } : {}),
        ...(options.key ? { "idempotency-key": options.key } : {}),
        "x-diandi-expected-tenant": tenant, "x-diandi-expected-owner": owner.id },
      body: options.data === undefined ? undefined : JSON.stringify(options.data),
      signal: AbortSignal.timeout(5_000), redirect: "error",
    });
    result = { status: response.status, body: await response.json() as Http["body"] };
  } catch (error) {
    result = { status: 0, body: { status: error instanceof Error ? error.name : "ClientError" } };
  }
  const now = performance.now();
  record(name, { at: scheduled, status: result.status, outcome: outcome(result), queueMs: Math.max(0, started - scheduled),
    timeMs: now - started, totalMs: now - scheduled, pool: owner.pool, cold: options.cold === true });
  return result;
}
const success = (response: Http) => response.status >= 200 && response.status < 300;

async function read(plan: Plan, scheduled: number, identity: string) {
  const { owner } = plan;
  const session = "cap-" + identity;
  const registration = await call("register", paths.register, owner, owner.reader, scheduled, {
    key: session, data: { consumer_id: session, session_id: session, agent_id: agent, capability_profile: "local_hydration_lifecycle",
      capabilities, lease_seconds: 300, protocol_versions: { memory_api: ["v1"] } },
  });
  if (!success(registration)) {
    record("prepare", { at: scheduled, status: 0, outcome: "RegistrationFailed", queueMs: performance.now() - scheduled,
      timeMs: 0, totalMs: performance.now() - scheduled, pool: owner.pool, cold: plan.cold });
    return;
  }
  const prepared = await call("prepare", paths.prepare, owner, owner.reader, scheduled, { key: session, cold: plan.cold, data: {
    turn_ref: { session_id: session, turn_id: "turn-" + identity },
    consumer_id: session, purpose: "respond_to_record", about_entity_id: owner.entity,
    current_input: { text: queryText }, domains: [hydration], time_basis: "recorded_at",
    ...(plan.index % 20 === 0 ? { read_after: { external_barriers: [{ stream_id: owner.stream, through_seq: owner.count - 1 }] } } : {}),
    max_items: 5, token_budget: 2_000,
  } });
  if (!success(prepared)) return;
  const items = prepared.body.items as { source_refs: { source_id: string }[] }[] | undefined;
  if (generation && prepared.body.result_status !== "degraded") {
    const coverage = prepared.body.coverage as { index_generation?: string } | undefined;
    const freshness = prepared.body.freshness as { channels?: Record<string, string> } | undefined;
    const counts = managedReads[phase] ??= { verified: 0, mismatched: 0 };
    if (coverage?.index_generation === generation.generationId && freshness?.channels?.vector === "current"
      && prepared.body.result_status === "ready" && (items?.length ?? 0) > 0) counts.verified++;
    else counts.mismatched++;
  }
  for (const item of items ?? []) {
    if (item.source_refs.some(reference => !reference.source_id.startsWith(owner.id + "-source-"))) wrongOwner++;
  }
  const checked = await call("validate", paths.validate, owner, owner.reader, performance.now(), {
    data: { bundle_ids: [prepared.body.bundle_id], consumer_id: session },
  });
  const state = (checked.body.results as { status?: string }[] | undefined)?.[0]?.status;
  if ((state && state !== "valid") || outcome(checked) === "CONSUMER_REVALIDATION_REQUIRED") {
    await call("changes", "/v1/changes?consumer_id=" + session, owner, owner.cleanup, performance.now());
  }
}

async function write(plan: Plan, scheduled: number, identity: string) {
  const { owner, index, kind } = plan;
  const key = "cap-write-" + identity;
  if (kind === "erase") {
    const ordinal = erasedOrdinals.get(owner.id) ?? owner.count - 1;
    erasedOrdinals.set(owner.id, ordinal - 1);
    await call(kind, paths.erase, owner, owner.eraser, scheduled, { key, data: {
      mode: "erase", targets: { source_ids: [sourceId(owner, ordinal)] }, reason_code: "user_requested",
    } });
    return;
  }
  if (kind === "ordered_import") {
    const sequence = 1 + (sequences.get(owner.id) ?? owner.count - 1);
    const id = owner.id + "-source-import-" + sequence;
    const accepted = await call(kind, paths.source, owner, owner.importer, scheduled, { key, data: {
      ...input(owner, id, index), mode: "ordered_import", source_kind: "external_record", authority_kind: "external_committed",
      external_record_ref: { system_id: externalSystem, record_id: id, external_version: "1" },
      upstream_change: { stream_id: owner.stream, stream_seq: sequence, event_id: key },
    } });
    if (!success(accepted)) return;
    sequences.set(owner.id, sequence);
    if (typeof accepted.body.operation_id !== "string") return;
    const deadline = performance.now() + 2_000;
    let applied = false;
    while (performance.now() < deadline) {
      const status = await call("import_status", "/v1/operations/" + accepted.body.operation_id, owner, owner.importer, performance.now());
      if (status.body.status === "applied") {
        applied = true;
        break;
      }
      if (!success(status)) break;
      await delay(50);
    }
    const elapsed = performance.now() - scheduled;
    record("import_applied", { at: scheduled, status: applied ? 200 : 0, outcome: applied ? "applied" : "ApplyNotObserved",
      queueMs: 0, timeMs: elapsed, totalMs: elapsed, pool: owner.pool, cold: false });
    return;
  }
  const amend = kind === "sync_revise";
  const expected = amend ? (revisions.get(owner.id) ?? 1) : 0;
  const id = amend ? anchorId(owner) : owner.id + "-source-sync-" + identity;
  const result = await call(kind, paths.source, owner, owner.writer, scheduled, { key, data: {
    ...input(owner, id, index), mode: "sync", source_kind: "user_input", authority_kind: "user_reported",
    expected_source_version: expected, caller_revision_key: key, ...(amend ? { revision_intent: "replace" } : {}),
  } });
  if (amend && success(result) && typeof result.body.source_version === "number") {
    revisions.set(owner.id, result.body.source_version);
  }
}

function round(value: number) { return Math.round(value * 100) / 100; }
function percentiles(values: number[]) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  return Object.fromEntries([50, 95, 99, 100].map(p => [
    p === 100 ? "max" : "p" + p, round(sorted[Math.ceil(sorted.length * p / 100) - 1]!),
  ]));
}
function summarize(samples: Sample[]) {
  const outcomes: Record<string, number> = {};
  let errors = 0;
  for (const sample of samples) {
    const status = String(sample.status) + "/" + sample.outcome;
    outcomes[status] = (outcomes[status] ?? 0) + 1;
    if (sample.status < 200 || sample.status >= 300) errors++;
  }
  return { offered: samples.length, completed: samples.filter(sample => sample.status !== 0).length,
    errors, errorRate: round(100 * errors / Math.max(1, samples.length)), outcomes,
    scheduledMs: percentiles(samples.map(sample => sample.totalMs)),
    httpMs: percentiles(samples.filter(sample => sample.outcome !== "RegistrationFailed").map(sample => sample.timeMs)),
    clientAndRegistrationQueueMs: percentiles(samples.map(sample => sample.queueMs)) };
}

async function run(phaseName: "warmup" | "formal", seconds: number) {
  if (seconds === 0) return;
  phase = phaseName;
  const plans = makePlans(phaseName, seconds);
  const ownerQueues = new Map<string, Promise<void>>();
  const cpu = process.cpuUsage();
  const startedAt = new Date().toISOString();
  const start = performance.now() + 50;
  let cpuSamples = 0;
  const startedLoad = loadavg();
  const timer = setInterval(() => { cpuSamples++; }, 10_000);
  try {
    // Planned arrivals never await the preceding request. Only a write that must match its
    // owner's previous CAS / stream coordinates queues behind that owner's preceding write.
    await Promise.all(plans.map(async plan => {
      const scheduled = start + plan.at;
      await delay(Math.max(0, scheduled - performance.now()));
      const identity = phaseName + "-" + plan.index;
      if (plan.kind === "prepare") return read(plan, scheduled, identity);
      const previous = ownerQueues.get(plan.owner.id) ?? Promise.resolve();
      const current = previous.catch(() => {}).then(() => write(plan, scheduled, identity));
      ownerQueues.set(plan.owner.id, current);
      return current;
    }));
    await delay(Math.max(0, start + seconds * 1_000 - performance.now()));
  } finally {
    clearInterval(timer);
    const elapsed = performance.now() - start;
    const consumed = process.cpuUsage(cpu);
    phaseTimings[phaseName] = { startedAt, elapsedSeconds: round(elapsed / 1_000), startedLoad, endedLoad: loadavg(),
      nodeCpuSeconds: round((consumed.user + consumed.system) / 1_000_000),
      planSha256: createHash("sha256").update(JSON.stringify(plans.map(({ at, owner, kind }) => [at, owner.id, kind]))).digest("hex"),
      plannedReads: seconds * 5, plannedWrites: seconds * 2, cpuSamples };
  }
}

const inputDatabase = new URL(process.env.MEMORY_TEST_DATABASE_URL ?? "");
assert.equal(inputDatabase.protocol, "postgresql:");
assert.equal(inputDatabase.hostname, "127.0.0.1", "Use an isolated IPv4 loopback PostgreSQL instance");
assert(!inputDatabase.searchParams.has("host"), "Database parameters cannot override the loopback host");
assert(/^\/postgres$|^\/[a-z0-9_]*test[a-z0-9_]*$/.test(inputDatabase.pathname), "Use a disposable benchmark database");
const schema = "d4_cap_" + randomUUID().replaceAll("-", "");
const database = connectDatabase(inputDatabase.toString(), schema);
const ledger = await mkdtemp(join(tmpdir(), "d4-cap-ledger-"));
let memory: Pick<Awaited<ReturnType<typeof startMemoryServer>>, "close" | "url"> | undefined;
const processSessions: Array<Awaited<ReturnType<typeof launchMemoryProcess>>> = [];

async function start() {
  if (split) {
    const running = await launchMemoryProcess({ databaseUrl: inputDatabase.toString(), schema, ledger, managedIndex: managed });
    processSessions.push(running);
    memory = { url: running.url, async close() { assert.equal(await running.stop(), 0, "Memory process shutdown failed"); } };
  } else {
    memory = await startMemoryServer({ database, port: 0, controlLedgerDirectory: ledger,
      ...(generation ? { retrievalIndex: { required: true, expectedGeneration: generation.generationId } } : {}) });
  }
  origin = memory.url;
}
try {
  await migrateDatabase(database, schema);
  const began = performance.now();
  await preload(database);
  const loadedSeconds = round((performance.now() - began) / 1_000);
  const [statistics] = (await database.query<{ count: number; source_bytes: string }>(`SELECT count(*)::int AS count,
    pg_total_relation_size('sources') + pg_total_relation_size('source_revisions') AS source_bytes FROM sources`)).rows;
  assert(statistics);
  const { count, source_bytes } = statistics;
  assert.equal(count, 120_000);
  const baseline = (await database.query(`SELECT version(), current_setting('shared_buffers') AS shared_buffers,
    current_setting('max_connections') AS max_connections, current_setting('work_mem') AS work_mem,
    current_setting('fsync') AS fsync, current_setting('synchronous_commit') AS synchronous_commit`)).rows[0];
  console.log(JSON.stringify({ capacityPreload: count, loadedSeconds, settings: config }));
  let index: object | undefined;
  if (managed) {
    const rebuildStarted = performance.now();
    generation = await rebuildRetrievalIndex(database, ledger);
    const rebuiltSeconds = round((performance.now() - rebuildStarted) / 1_000);
    assert.equal(generation.projectedRows, count - owners.length, "Only external hydration sources should be projected");
    await database.query("ANALYZE retrieval_projection");
    const [projection] = (await database.query(`SELECT representation,
      pg_total_relation_size('retrieval_projection')::double precision AS "projectionBytes"
      FROM index_generation WHERE singleton AND state='active'`)).rows;
    assert.equal(projection?.representation, "nfkc-char-bigram-96-v1");
    index = { ...generation, ...projection, rebuiltSeconds };
    console.log(JSON.stringify({ capacityManagedIndex: index }));
  }
  await start();
  await run("warmup", config.warmupSeconds);
  console.log(JSON.stringify({ capacityPhase: "warmup_done", settings: config }));
  await run("formal", config.formalSeconds);
  console.log(JSON.stringify({ capacityPhase: "formal_done", settings: config }));
  phase = "cold";
  const coldStarted = performance.now();
  for (let turn = 0; turn < config.coldRounds; turn++) {
    await memory!.close();
    memory = undefined;
    await start();
    for (let index = 0; index < 5; index++) {
      const readIndex = 5 * turn + index;
      await read({ kind: "prepare", owner: owners[95 + index]!, index: readIndex, at: 0, cold: true },
        performance.now(), "cold-" + readIndex);
    }
  }
  assert.equal(wrongOwner, 0, "A bundle contained another owner's source");
  const formalReads = measurements.get("formal/prepare") ?? [];
  const formalWrites = ["sync_new", "sync_revise", "ordered_import", "erase"].flatMap(kind => measurements.get("formal/" + kind) ?? []);
  assert.equal(formalReads.length, config.formalSeconds * 5);
  assert.equal(formalWrites.length, config.formalSeconds * 2);
  const coldReads = measurements.get("cold/prepare") ?? [];
  assert.equal(coldReads.length, config.coldRounds * 5);
  const topology = split ? {
    runnerPid: process.pid,
    postgresPid: Number(process.env.D4_CAP_POSTGRES_PID),
    memory: processSessions.map(item => ({ apiPid: item.pid, workerPids: item.observedWorkerPids(), limits: item.limits })),
  } : undefined;

  console.log("D4 capacity report " + JSON.stringify({
    mode: split ? "separate API, ordered import worker, PostgreSQL and load generator" : "local hydration service with control ledger; no full P0 certification",
    host: { platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model, logicalCpu: cpus().length,
      ramGiB: round(totalmem() / 2 ** 30), postgres: baseline, node: process.version, nodePeakRssKiB: process.resourceUsage().maxRSS,
      nodeResourceScope: split ? "load generator" : "load generator and Memory server" },
    ...(topology ? { topology } : {}),
    query: { text: queryText, readBarrierEvery: 20, maxItems: 5, tokenBudget: 2_000 },
    ...(index ? { index, managedReads } : {}),
    corpus: { seed, count, loadedSeconds, sourceBytes: Number(source_bytes), owners: { warm: 95, reservedCold: 5, heavy: 2 },
      shape: "synthetic hydration, one entity; 40–200 Chinese characters in source plus hydration fields; schema-level preload" },
    config, targets: { readRps: 5, writeRps: 2, prepareP95Ms: 800, prepareP99Ms: 1_500, syncP95Ms: 250,
      syncP99Ms: 750, validateP95Ms: 150, validateP99Ms: 400 },
    phases: phaseTimings,
    metrics: Object.fromEntries([...measurements].map(([key, rows]) => [key, summarize(rows)])),
    formalRps: { offeredReads: formalReads.length / config.formalSeconds, offeredWrites: formalWrites.length / config.formalSeconds,
      successfulReads: round(formalReads.filter(row => row.status === 200).length / config.formalSeconds),
      successfulWrites: round(formalWrites.filter(row => row.status >= 200 && row.status < 300).length / config.formalSeconds) },
    formalReadsByPool: Object.fromEntries(["warm", "reserved", "heavy"].map(pool => [
      pool, summarize(formalReads.filter(row => row.pool === pool)),
    ])),
    mixedColdFirstReads: summarize(formalReads.filter(row => row.cold)),
    mixedReservedFollowUpReads: summarize(formalReads.filter(row => row.pool === "reserved" && !row.cold)),
    cold: { appRestartRounds: config.coldRounds, firstReads: coldReads.length,
      elapsedSeconds: round((performance.now() - coldStarted) / 1_000),
      scope: split ? "restarted API and worker OS processes, fresh context identity; PostgreSQL remained warm"
        : "recreated Memory HTTP service and fresh context identity per round; PG was not cold; no application embedding cache",
      reservedOwners: owners.filter(owner => owner.pool === "reserved").map(owner => owner.id) },
    wrongOwner, paidModelCalls: 0,
    limitations: ["shared local host", ...(split ? [] : ["single Node process contains HTTP server and open-arrival client"]),
      "on-demand registrations and bundle validations measured separately", "stateless test client; no Agent host ACK workload",
      managed ? "local SQL character embeddings; no external embedding or extraction" : "no embedding, vector search, or extraction",
      "no claim about production capacity or cold disk"],
  }));
} finally {
  try {
    await memory?.close();
    await database.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  } finally {
    await database.end();
    await rm(ledger, { recursive: true, force: true });
  }
}
