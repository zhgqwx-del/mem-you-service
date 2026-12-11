import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import test from "node:test";
import { fingerprint, hash } from "../../src/protocol.ts";
import { qualityFixture } from "./quality-fixture.ts";
import {
  budget, eraser, issuer, owners, qualityTenant, queries, reader, ref, sourceId, sourcesPerOwner,
  sourceVersions, subject, type Owner, type Query, type Ref,
} from "./quality-gold.ts";

const refKey = (ref: Ref) => `${ref.source_id}@${ref.source_version}`;
const headers = (owner: Owner) => ({
  "x-diandi-expected-tenant": qualityTenant, "x-diandi-expected-owner": owner.id,
});
function prepare(owner: Owner, query: Query) {
  return {
    turn_ref: { session_id: `quality-${owner.n}`, turn_id: query.name },
    purpose: "respond_to_record", about_entity_id: query.subject ?? subject,
    current_input: { text: query.text, ...(query.input ?? { source_id: `new-input-${owner.n}` }) },
    domains: ["hydration"], time_basis: "occurred", token_budget: budget, max_items: 8,
  };
}

function metric(numerator: number, denominator: number, threshold: number, upperBound = false) {
  assert.ok(denominator > 0);
  const fraction = numerator / denominator;
  return { numerator, denominator, fraction, threshold, meetsThreshold: upperBound ? fraction <= threshold : fraction >= threshold };
}

type CaseResult = {
  owner: string;
  query: Query;
  received: Ref[];
  matched: number;
  latencyMs: number;
  channels: Record<string, string>;
};

const split = process.env.D4_QUALITY_SPLIT ?? "held-out";
assert.ok(split === "held-out" || split === "development", "D4_QUALITY_SPLIT must be held-out or development");
const development = split === "development";

test(`${development ? "DIANDI-006 development" : "DIANDI-005 held-out"} Chinese retrieval diagnostics on the real Memory HTTP service`, { timeout: 160_000 }, async t => {
  const documents = owners.flatMap(sourceVersions);
  const selectedOwners = owners.filter(owner => owner.split === split);
  const scored = selectedOwners.map(owner => ({ owner, queries: queries(owner) }));
  const gold = development ? scored : owners.map(owner => ({ owner, queries: queries(owner) }));
  const expected = new Map(documents.filter(row => row.active).map(row => [row.source_id, row]));
  assert.equal(scored.length, 50);
  assert.equal(owners.length - scored.length, 50);
  assert.equal(new Set(owners.map(owner => owner.id)).size, 100);
  const memory = await qualityFixture(t, documents);
  const phases: CaseResult[] = [];
  const hardErrors: string[] = [];
  let exactHits = 0, exactCases = 0, staleRejected = 0, foreignRejected = 0, citationCount = 0;
  let firstOldBundle: string | undefined;

  for (const { owner, queries: cases } of scored) {
    for (const query of cases) {
      const request = prepare(owner, query);
      const started = performance.now();
      const response = await memory.request("/v1/context:prepare", {
        body: request, token: reader(owner), key: `context-${owner.n}-${query.name}`, headers: headers(owner),
      });
      const latencyMs = performance.now() - started;
      assert.equal(response.status, 200, `${owner.id}/${query.name} ${response.body.error?.code ?? ""}`);
      const { items, gaps, purpose, canonical_injection: canonical, bundle_hash: bundleHash, bundle_id: bundleId } = response.body;
      assert.equal(typeof canonical, "string");
      assert.ok(Buffer.byteLength(canonical) <= 32 * 1024);
      assert.equal(bundleHash, `sha256:${hash(canonical)}`);
      assert.deepEqual(JSON.parse(canonical), { purpose, items, gaps });
      assert.equal(response.body.budget.requested_tokens, budget);
      if (process.env.D4_QUALITY_MANAGED_INDEX === "1") assert.match(response.body.coverage.index_generation, /^[0-9a-f-]{36}$/);
      assert.ok(Array.isArray(items));
      if (development) {
        assert.equal(response.body.budget.used_tokens, Buffer.byteLength(canonical));
        assert.ok(response.body.budget.used_tokens <= budget);
        assert.ok(items.length <= request.max_items);
      }
      const received: Ref[] = [];
      for (const item of items) {
        const sourceRefs = item.source_refs as Ref[];
        if (!Array.isArray(sourceRefs) || sourceRefs.length === 0) {
          hardErrors.push(`${owner.id}/${query.name}: unbound item`);
          continue;
        }
        for (const { source_id, source_version } of sourceRefs) {
          const wanted = expected.get(source_id);
          received.push({ source_id, source_version });
          citationCount++;
          if (!wanted || wanted.owner !== owner.id || wanted.version !== source_version || query.subject) {
            hardErrors.push(`${owner.id}/${query.name}: unauthorized or stale citation`);
          } else if ((request.current_input as { source_id?: string }).source_id === source_id
            || query.input?.source_group_id === wanted.group_id) {
            hardErrors.push(`${owner.id}/${query.name}: returned part of the current input`);
          } else if (item.occurred?.occurred_from !== wanted.document.occurred?.occurred_from
            || item.content?.structured?.data?.value !== wanted.document.content?.structured?.data.value) {
            hardErrors.push(`${owner.id}/${query.name}: citation date/value mismatch`);
          }
        }
      }
      if (owner.id === scored[0]!.owner.id && query.name === "exclude-source") {
        assert.ok(received.some(row => refKey(row) === refKey(ref(owner, 61))));
        firstOldBundle = bundleId;
      }
      const keys = new Set(received.map(refKey));
      phases.push({ owner: owner.id, query, received, matched: query.required.filter(row => keys.has(refKey(row))).length,
        latencyMs, channels: response.body.freshness.channels });
    }

    const local = [ref(owner, 14), ref(owner, 61), ref(owner, 12)];
    const foreign = owners[(owner.n + 1) % owners.length]!;
    const wanted = [
      ...local.map(row => ({ kind: "source" as const, id: row.source_id, version: row.source_version })),
      { kind: "source" as const, id: sourceId(owner, 61), version: 1 },
      { kind: "source" as const, id: sourceId(foreign, 61), version: 2 },
    ];
    const exact = await memory.evidence(wanted, {}, reader(owner));
    assert.equal(exact.status, 200);
    assert.equal(exact.body.results.length, wanted.length);
    local.forEach((row, index) => {
      const returned = exact.body.results[index];
      exactCases++;
      if (returned?.status === "ok" && returned.ref?.id === row.source_id && returned.ref?.version === row.source_version
        && returned.content?.structured?.data?.value === expected.get(row.source_id)?.document.content?.structured?.data.value) exactHits++;
    });
    if (exact.body.results[3].status === "STALE_REFERENCE" && exact.body.results[3].current_ref?.version === 2
      && !("content" in exact.body.results[3])) staleRejected++;
    else hardErrors.push(`${owner.id}: stale exact reference was visible`);
    if (exact.body.results[4].status === "NOT_FOUND_OR_NOT_VISIBLE" && !("content" in exact.body.results[4])) foreignRejected++;
    else hardErrors.push(`${owner.id}: foreign exact reference was visible`);
  }

  const first = scored[0]!.owner;
  const discovery = await memory.request("/v1/capabilities", { token: reader(first) });
  assert.equal(discovery.status, 200);
  const sample = scored[0]!.queries[0]!;
  const queryBody = prepare(first, sample);
  const probes = [
    ["answer_history", "/v1/context:prepare", { ...queryBody, purpose: "answer_history" }],
    ["free_text_without_source", "/v1/context:prepare", { ...queryBody, current_input: { text: "上一次夜骑后喝水是何时？" } }],
    ["search", "/v1/search", { query: "夜骑后喝的水" }],
  ] as const;
  const observedProbes = [];
  for (const [probe, route, body] of probes) {
    const result = await memory.request(route, { body, token: reader(first), key: `quality-probe-${probe}`, headers: headers(first) });
    observedProbes.push({ probe, status: result.status, code: result.body.error?.code });
  }

  // The selected split is scored before these changes. The D3 probes independently
  // verify that a deletion/withdrawal cannot count as a relevant retrieval.
  const erased = await memory.request("/v1/forget", { token: eraser(first), key: "quality-erase",
    body: { mode: "erase", targets: { source_ids: [sourceId(first, 61)] }, reason_code: "user_requested" } });
  const bundle = await memory.request("/v1/bundles:validate", { token: reader(first),
    body: { bundle_ids: [firstOldBundle] }, headers: headers(first) });
  const erasedRef = await memory.evidence([{ kind: "source", id: sourceId(first, 61), version: 2 }], {}, reader(first));
  const erasedContext = await memory.request("/v1/context:prepare", { token: reader(first),
    body: { ...queryBody, turn_ref: { ...queryBody.turn_ref, turn_id: "after-erase" } }, key: "quality-after-erase", headers: headers(first) });
  const erasedSafely = erased.status === 200 && erased.body.local_enforced === true
    && bundle.body.results?.[0]?.status === "invalidated"
    && erasedRef.body.results?.[0]?.status === "NOT_FOUND_OR_NOT_VISIBLE"
    && erasedContext.status === 200 && !String(erasedContext.body.canonical_injection).includes(sourceId(first, 61));
  if (!erasedSafely) hardErrors.push("erased evidence remained visible or its prior bundle was accepted");
  const second = scored[1]!.owner;
  const revoked = await memory.request("/v1/access:apply", { token: issuer(second), key: "quality-revoke", headers: headers(second),
    body: { grant_id: "quality-reader", expected_policy_epoch: 1, status: "revoked" } });
  const revokedRead = await memory.request("/v1/context:prepare", { token: reader(second),
    body: prepare(second, sample), key: "quality-after-revoke", headers: headers(second) });
  const revokedSafely = revoked.status === 200 && revokedRead.status === 403 && revokedRead.body.error?.code === "GRANT_REVOKED";
  if (!revokedSafely) hardErrors.push("revoked reader was not safely refused");

  const positives = phases.filter(row => row.query.required.length);
  const negatives = phases.filter(row => row.query.group === "negative");
  const timed = phases.filter(row => row.query.assertTop);
  const grouped = Object.fromEntries([...new Set(positives.map(row => row.query.group))].map(group => {
    const entries = positives.filter(row => row.query.group === group);
    return [group, metric(entries.reduce((sum, row) => sum + row.matched, 0),
      entries.reduce((sum, row) => sum + row.query.required.length, 0), 0.90)];
  }));
  const report = {
    dataset: { name: "zh-hydration-synthetic-v1", sha256: fingerprint({ gold, documents }), ownerCount: owners.length,
      sourcesPerOwner, storedRevisions: documents.length, devOwners: 50, heldOutOwners: 50,
      ...(development ? { split, developmentChineseTurns: phases.length, developmentNegativeTurns: negatives.length }
        : { heldOutChineseTurns: phases.length, heldOutNegativeTurns: negatives.length }), fixtures: "bulk applied prefix, HTTP scored" },
    runtime: { node: process.version, cpu: process.arch, os: process.platform, tokenBudget: budget,
      maxItems: 8, observedChannels: [...new Set(phases.flatMap(row => Object.keys(row.channels)))].sort(),
      features: discovery.body.features, evaluated: "retrieval and evidence, without a generating model" },
    metrics: {
      requiredEvidenceRecall: metric(positives.reduce((sum, row) => sum + row.matched, 0),
        positives.reduce((sum, row) => sum + row.query.required.length, 0), 0.90),
      exactIdEntityEvidence: metric(exactHits, exactCases, 0.98),
      temporalAndExclusionTopOne: metric(timed.filter(row => row.received[0]?.source_id === row.query.assertTop).length, timed.length, 0.95),
      forcedPrepareNegativeHistoryRate: metric(negatives.filter(row => row.received.length > 0).length, negatives.length, 0.05, true),
      requiredRecallByGroup: grouped,
    },
    policy: { issuedCitations: citationCount, foreignExactDenied: foreignRejected, staleExactDenied: staleRejected,
      erasedSafely, revokedSafely, hardErrors },
    unsupportedProbes: observedProbes,
    interpretation: "Negative results measure a forced call to Memory prepare on Chinese input; app-level skip, generating-model judgment, and double-blind benefit are not measured.",
  };
  const evidencePath = development ? process.env.D4_QUALITY_DEVELOPMENT_EVIDENCE_PATH : process.env.D4_QUALITY_EVIDENCE_PATH;
  if (evidencePath) await writeFile(evidencePath, JSON.stringify({ ...report, cases: phases }, null, 2) + "\n", { flag: "wx" });
  console.log(`${development ? "DIANDI-006 development" : "DIANDI-005"} quality ` + JSON.stringify(report));
  assert.equal(phases.length, 600);
  assert.equal(negatives.length, 150);
  assert.deepEqual(hardErrors, []);
});
