import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Pool, PoolClient } from "pg";
import { authorize, checkScope, lockOwner, scopeValues, type Credential, type Grant, type Scope } from "./auth.ts";
import { transaction } from "./db.ts";
import { readReady } from "./evidence.ts";
import { planHydrationQuery } from "./hydration-query.ts";
import { parseHydrationCalendarDate } from "./hydration-time-query.ts";
import type { LifecycleAdmission } from "./lifecycle-admission.ts";
import { assertConsumerContext } from "./lifecycle-consumers.ts";
import { ApiError, fingerprint, hash, isRecordDomain, missing, unsupported,
  type PrepareRequest, type RecordDomain, type ValidateRequest } from "./protocol.ts";
import { readRetrievalGeneration, type RetrievalIndexGate } from "./retrieval-index.ts";
import type { StoredSource } from "./sources.ts";

const ttlMs = 5 * 60 * 1_000;
const purpose = "respond_to_record";
type RankedChannel = "lexical" | "structured";
type Recall = ReturnType<typeof planHydrationQuery> & { date?: string };

type Source = {
  source_id: string;
  head_version: string;
  generation: number;
  document: StoredSource;
};
type Dependency = { kind: "source"; id: string; version: number };
type Snapshot = {
  policy_epoch: number;
  visibility_generation: number;
  dependencies: Dependency[];
  external_barriers_satisfied: NonNullable<NonNullable<PrepareRequest["read_after"]>["external_barriers"]>;
};
type Metadata = {
  domain?: RecordDomain;
  time_basis: PrepareRequest["time_basis"];
  snapshot_at: string;
  requested_tokens: number;
  truncated: boolean;
  channel?: RankedChannel;
  index_generation?: string;
  vector_ranked?: boolean;
};
type Bundle = {
  bundle_id: string;
  entity_id: string;
  request_hash: string;
  bundle_hash: string;
  snapshot: Snapshot;
  metadata: Metadata;
  expires_at: Date;
  consumer_id: string | null;
  lifecycle_invalidated: boolean;
};

type Selection = {
  entityId: string;
  domain: RecordDomain;
  timeBasis?: PrepareRequest["time_basis"];
  exclude?: PrepareRequest["current_input"];
  ids?: string[];
  recall?: Recall;
  limit: number;
  indexGeneration?: string;
  vectorQuery?: string;
};

const formalSource = {
  hydration: `s.domains=ARRAY['hydration']::text[] AND r.document#>>'{content,structured,schema_id}'='hydration.beverage'
    AND r.document#>>'{content,structured,data,beverage_kind}'='water'`,
  "health.weight": `s.domains=ARRAY['health.weight']::text[] AND r.document#>>'{content,structured,schema_id}'='health.weight'`,
} satisfies Record<RecordDomain, string>;

// Match the named calendar day in the source's timezone. The request does not
// supply a timezone from which to construct one global UTC interval.
const localDayMatch = `CASE
  WHEN $8='recorded_at' THEN
    ((r.document->>'recorded_at')::timestamptz AT TIME ZONE (r.document->>'timezone'))::date=$10::date
  WHEN event.precision='day' THEN event.start::date=$10::date
  WHEN event.precision IN ('minute','second') THEN
    (event.start::timestamptz AT TIME ZONE event.zone)::date=$10::date
  WHEN event.precision='interval' THEN
    (event.start IS NULL OR event.start::timestamptz < (($10::date + 1)::timestamp AT TIME ZONE event.zone)) AND
    (event.finish IS NULL OR event.finish::timestamptz > ($10::date::timestamp AT TIME ZONE event.zone))
  ELSE false END`;

async function sources(client: PoolClient, grant: Grant, selection: Selection): Promise<Source[]> {
  if (selection.ids?.length === 0) return [];
  const recall = selection.recall;
  const ranked = recall && (recall.lexical.length > 0 || recall.amountsMl.length > 0 || recall.date !== undefined);
  const date = recall?.date ?? null;
  const generation = recall?.lexical.length ? selection.indexGeneration : undefined;
  const vectorQuery = generation === undefined ? undefined : selection.vectorQuery;
  if (generation !== undefined) {
    const missingProjection = await client.query(`SELECT 1 FROM retrieval_canonical_input c
      JOIN sources s USING (tenant_id,owner_id,source_id)
      JOIN external_bindings b USING (tenant_id,owner_id,source_id,source_version)
      JOIN external_streams e USING (tenant_id,owner_id,stream_id)
      WHERE (c.tenant_id,c.owner_id)=($1,$2) AND s.entity_id=$3 AND b.stream_id=ANY($4::text[])
        AND e.health<>'quarantined' AND NOT EXISTS (SELECT 1 FROM retrieval_projection p
          WHERE (p.generation_id,p.tenant_id,p.owner_id,p.source_id,p.source_version,p.canonical_sha256)
            =($5,c.tenant_id,c.owner_id,c.source_id,c.source_version,c.canonical_sha256)) LIMIT 1`,
    [...scopeValues(grant), selection.entityId, grant.streams, generation]);
    if (missingProjection.rowCount) throw new ApiError(503, "PLANNED_CHANNEL_UNAVAILABLE", "The retrieval projection is incomplete.", true);
  }
  const lexicalText = generation === undefined ? "lower(normalize(r.document#>>'{content,text}', NFKC))" : "p.lexical_text";
  const { rows } = await client.query<Source>(
    `${vectorQuery === undefined ? "" : "WITH query_vector AS MATERIALIZED (SELECT retrieval_feature_vector($14::text) AS embedding)"}
     SELECT s.source_id,s.head_version,r.document,(o.result->>'visibility_generation')::double precision AS generation
       FROM sources s
       JOIN source_revisions r ON (r.tenant_id,r.owner_id,r.source_id,r.version)=(s.tenant_id,s.owner_id,s.source_id,s.head_version)
       JOIN external_bindings b ON (b.tenant_id,b.owner_id,b.source_id,b.source_version)=(s.tenant_id,s.owner_id,s.source_id,s.head_version)
       JOIN external_streams e ON (e.tenant_id,e.owner_id,e.stream_id)=(b.tenant_id,b.owner_id,b.stream_id)
       JOIN operations o ON o.operation_id=r.operation_id
       ${generation === undefined ? "" : `LEFT JOIN retrieval_projection p
         ON (p.tenant_id,p.owner_id,p.source_id,p.source_version)=(s.tenant_id,s.owner_id,s.source_id,s.head_version)
         AND p.generation_id=$13`}
       ${vectorQuery === undefined ? "" : "CROSS JOIN query_vector"}
       ${ranked ? `CROSS JOIN LATERAL (
         SELECT r.document#>>'{occurred,time_precision}' AS precision, r.document#>>'{occurred,occurred_from}' AS start,
           r.document#>>'{occurred,occurred_to}' AS finish, r.document#>>'{occurred,timezone}' AS zone
       ) event
       CROSS JOIN LATERAL (
         SELECT COALESCE(sum(concept.weight),0) AS lexical_score
         FROM jsonb_to_recordset($11::jsonb) AS concept(alternatives text[], weight integer)
         WHERE EXISTS (SELECT 1 FROM unnest(concept.alternatives) AS term
           WHERE strpos(${lexicalText}, term) > 0)
       ) score` : ""}
       WHERE (s.tenant_id,s.owner_id)=($1,$2) AND s.entity_id=$3
         AND s.kind='external_record' AND (${formalSource[selection.domain]}) AND b.stream_id=ANY($4::text[])
         AND r.document->>'lifecycle'='active' AND r.document->>'authority_kind'='external_committed'
         AND e.health<>'quarantined'
         AND ($5::text IS NULL OR s.source_id<>$5) AND ($6::text IS NULL OR s.group_id<>$6)
         AND ($7::text[] IS NULL OR s.source_id=ANY($7))
         AND ($8::text <> 'occurred' OR r.document#>>'{occurred,occurred_from}' IS NOT NULL
              ${date ? "OR r.document#>>'{occurred,occurred_to}' IS NOT NULL" : ""})
         ${ranked ? `AND ($10::date IS NULL OR (${localDayMatch}))
         AND (cardinality($12::numeric[]) = 0 OR (r.document#>>'{content,structured,data,value}')::numeric=ANY($12))
         AND ($10::date IS NOT NULL OR cardinality($12::numeric[]) > 0 OR score.lexical_score > 0)` : ""}
       ORDER BY ${ranked ? "score.lexical_score DESC," : ""}
         ${vectorQuery === undefined ? "" : "retrieval_cosine(p.embedding,query_vector.embedding) DESC NULLS LAST,"}
         CASE WHEN $8='occurred' THEN
           CASE WHEN r.document#>>'{occurred,time_precision}'='day' THEN
             (r.document#>>'{occurred,occurred_from}')::date::timestamp AT TIME ZONE (r.document#>>'{occurred,timezone}')
           ELSE (r.document#>>'{occurred,occurred_from}')::timestamptz END
         ELSE (r.document->>'recorded_at')::timestamptz END DESC NULLS LAST, s.source_id
       LIMIT $9`,
    [...scopeValues(grant), selection.entityId, grant.streams, selection.exclude?.source_id ?? null,
      selection.exclude?.source_group_id ?? null, selection.ids ?? null, selection.timeBasis ?? "recorded_at", selection.limit,
      ...(ranked ? [date, JSON.stringify(recall.lexical), recall.amountsMl] : []),
      ...(generation === undefined ? [] : [generation]), ...(vectorQuery === undefined ? [] : [vectorQuery])],
  );
  return rows;
}

function bundleBody(visible: Source[], truncated: boolean, channel?: RankedChannel) {
  const items = visible.map(source => ({
    authority_kind: "external_committed",
    content: { structured: source.document.content!.structured! },
    source_refs: [{ source_id: source.source_id, source_version: Number(source.head_version) }],
    selection_reason: channel ?? "recent",
    usage: "historical_context_only",
    ...(source.document.occurred ? { occurred: source.document.occurred } : {}),
    recorded_at: source.document.recorded_at,
    ...(source.document.recorded_at_basis ? { recorded_at_basis: source.document.recorded_at_basis } : {}),
  }));
  const gaps = truncated ? [{ code: "history_budget_limited" }] : [];
  const canonical_injection = JSON.stringify({ purpose, items, gaps });
  return { purpose, items, gaps, canonical_injection };
}

async function contextGrant(client: PoolClient, auth: Credential, expectedScope: Scope | undefined, lock = false): Promise<Grant> {
  const grant = await authorize(client, auth, "context.read", lock);
  if (grant.caller_type !== "trusted_adapter") {
    throw new ApiError(403, "ACTION_NOT_ALLOWED", "Only a trusted adapter can prepare or validate context.");
  }
  if (expectedScope && (grant.tenant_id !== expectedScope.tenant_id || grant.owner_id !== expectedScope.owner_id)) throw missing();
  return grant;
}

function expired(bundle: Bundle): boolean {
  return bundle.expires_at.getTime() <= Date.now();
}

async function currentSources(client: PoolClient, grant: Grant, bundle: Bundle, indexGeneration: string | undefined): Promise<Source[] | undefined> {
  // Existing drinking bundles predate the domain marker.
  const domain = bundle.metadata.domain ?? "hydration";
  if (bundle.lifecycle_invalidated || bundle.snapshot.policy_epoch !== Number(grant.policy_epoch)
    || bundle.metadata.index_generation !== indexGeneration
    || !grant.entities.includes(bundle.entity_id) || !isRecordDomain(domain) || !grant.domains.includes(domain)) return undefined;
  const refs = bundle.snapshot.dependencies;
  const visible = await sources(client, grant, { entityId: bundle.entity_id, domain, ids: refs.map(ref => ref.id), limit: refs.length });
  const byId = new Map(visible.map(source => [source.source_id, source]));
  const ordered: Source[] = [];
  for (const ref of refs) {
    const source = byId.get(ref.id);
    if (!source || Number(source.head_version) !== ref.version) return undefined;
    ordered.push(source);
  }
  return ordered;
}

function bundleResponse(bundle: Bundle, visible: Source[]) {
  const { channel } = bundle.metadata;
  const body = bundleBody(visible, bundle.metadata.truncated, channel);
  if (`sha256:${hash(body.canonical_injection)}` !== bundle.bundle_hash) throw invalidated();
  return {
    ...body,
    bundle_id: bundle.bundle_id,
    bundle_kind: "context",
    bundle_hash: bundle.bundle_hash,
    result_status: visible.length ? "ready" : "empty",
    expires_at: bundle.expires_at.toISOString(),
    snapshot: bundle.snapshot,
    freshness: { read_after_satisfied: true, channels: { [channel ?? "recent"]: "current",
      ...(bundle.metadata.vector_ranked ? { vector: "current" } : {}) } },
    budget: { requested_tokens: bundle.metadata.requested_tokens,
      used_tokens: Buffer.byteLength(body.canonical_injection), budget_accounting: "estimate", truncated: bundle.metadata.truncated },
    next_actions: [],
    coverage: { time_basis: bundle.metadata.time_basis, snapshot_at: bundle.metadata.snapshot_at, resolved_time_range: null,
      ...(bundle.metadata.index_generation ? { index_generation: bundle.metadata.index_generation } : {}) },
  };
}

const invalidated = () => new ApiError(409, "BUNDLE_INVALIDATED", "The prepared evidence is no longer current.");
const bundleExpired = () => new ApiError(410, "BUNDLE_EXPIRED", "The prepared evidence has expired.");
const freshnessTimeout = () => new ApiError(504, "FRESHNESS_TIMEOUT", "The requested history was not verified before the deadline.", true);

async function withFreshness<T>(database: Pool, deadlineMs: number, readOnly: boolean,
  lifecycle: LifecycleAdmission | undefined, attempt: (client: PoolClient) => Promise<T | undefined>): Promise<T> {
  const deadline = performance.now() + deadlineMs;
  const observe = async () => {
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) throw freshnessTimeout();
    return transaction(database, async client => {
      await client.query("SELECT set_config('statement_timeout',$1,true)", [`${remaining}ms`]);
      const value = await attempt(client);
      if (value !== undefined && performance.now() >= deadline) throw freshnessTimeout();
      return value;
    }, readOnly).catch(error => {
      if (error?.code === "57014") throw freshnessTimeout();
      throw error;
    });
  };
  do {
    const result = await (lifecycle ? lifecycle.run(observe) : observe());
    if (result !== undefined) return result;
    const wait = Math.min(20, deadline - performance.now());
    if (wait > 0) await delay(wait);
  } while (performance.now() < deadline);
  throw freshnessTimeout();
}

export function prepareContext(database: Pool, auth: Credential, key: string, request: PrepareRequest, expectedScope?: Scope,
  lifecycle?: LifecycleAdmission, retrievalGate?: RetrievalIndexGate) {
  const journal = lifecycle?.journal;
  if (!journal && request.consumer_id) throw unsupported();
  return withFreshness(database, request.deadline_ms, false, lifecycle, async client => {
    const grant = await contextGrant(client, auth, expectedScope, true);
    const { domains, reference_source } = request;
    const [domain] = domains;
    checkScope(grant, { entity_id: request.about_entity_id, domains });
    await lockOwner(client, grant);
    const consumer = journal ? await assertConsumerContext(client, grant, request.consumer_id, request.turn_ref.session_id, domain) : undefined;
    if (!(await readReady(client, grant, request.read_after))) return undefined;
    const indexGeneration = await readRetrievalGeneration(client, retrievalGate);

    const scope = [...scopeValues(grant), grant.grant_id];
    const requestHash = fingerprint(request);
    const prior = (await client.query<Bundle>(`SELECT * FROM context_bundles
      WHERE (tenant_id,owner_id,grant_id,request_key)=($1,$2,$3,$4)`, [...scope, key])).rows[0];
    if (prior) {
      if (prior.request_hash !== requestHash) throw new ApiError(409, "IDEMPOTENCY_PAYLOAD_MISMATCH", "The preparation key is already bound.");
      if (expired(prior)) throw bundleExpired();
      const visible = await currentSources(client, grant, prior, indexGeneration);
      if (!visible) throw invalidated();
      return bundleResponse(prior, visible);
    }

    const turn = [request.turn_ref.session_id, request.turn_ref.turn_id, request.preparation_revision];
    const bound = (await client.query(`SELECT 1 FROM context_bundles
      WHERE (tenant_id,owner_id,grant_id,session_id,turn_id,preparation_revision)=($1,$2,$3,$4,$5,$6)`, [...scope, ...turn])).rowCount;
    if (bound) throw new ApiError(409, "PREPARATION_REVISION_CONFLICT", "The turn preparation revision is already bound.");
    if (consumer && (await client.query(`SELECT 1 FROM context_bundles WHERE (tenant_id,owner_id,consumer_id)=($1,$2,$3)`,
      [...scopeValues(grant), consumer.consumer_id])).rowCount) {
      throw new ApiError(409, "PREPARATION_REVISION_CONFLICT", "The local consumer can bind one protected bundle.");
    }

    const text = request.current_input.text;
    const recall = domain === "hydration" ? { ...planHydrationQuery(text), date: parseHydrationCalendarDate(text) } : undefined;
    const channel: RankedChannel | undefined = recall?.suppressHistory ? undefined : reference_source || recall?.date || (recall?.amountsMl.length ?? 0) > 0 ? "structured"
      : (recall?.lexical.length ?? 0) > 0 ? "lexical" : undefined;
    const vectorQuery = indexGeneration !== undefined && channel === "lexical" ? text : undefined;
    const candidates = recall?.suppressHistory ? [] : await sources(client, grant, { entityId: request.about_entity_id, domain,
      timeBasis: request.time_basis, exclude: request.current_input, recall, limit: request.max_items + 1,
      ids: reference_source ? [reference_source.source_id] : undefined, indexGeneration, vectorQuery });
    if (reference_source) {
      const [target] = candidates;
      if (!target) throw missing();
      if (Number(target.head_version) !== reference_source.source_version) {
        throw new ApiError(409, "STALE_REFERENCE", "The requested source version is not current.");
      }
    }
    const visible = candidates.slice(0, request.max_items);
    let truncated = visible.length < candidates.length;
    let body = bundleBody(visible, truncated, channel);
    while (visible.length > 1 && Buffer.byteLength(body.canonical_injection) > request.token_budget) {
      visible.pop();
      truncated = true;
      body = bundleBody(visible, truncated, channel);
    }
    if (Buffer.byteLength(body.canonical_injection) > request.token_budget) {
      throw new ApiError(422, "TOKEN_BUDGET_TOO_SMALL", "The minimum context cannot fit the requested budget.", false, { limit_kind: "token_budget" });
    }
    const now = new Date();
    const bundle: Bundle = {
      bundle_id: randomUUID(), entity_id: request.about_entity_id, request_hash: requestHash,
      bundle_hash: `sha256:${hash(body.canonical_injection)}`, expires_at: new Date(now.getTime() + ttlMs),
      consumer_id: consumer?.consumer_id ?? null, lifecycle_invalidated: false,
      metadata: { ...(domain === "hydration" ? {} : { domain }), time_basis: request.time_basis,
        snapshot_at: now.toISOString(), requested_tokens: request.token_budget, truncated, channel,
        ...(indexGeneration === undefined ? {} : { index_generation: indexGeneration }),
        ...(vectorQuery === undefined ? {} : { vector_ranked: true }) },
      snapshot: {
        policy_epoch: Number(grant.policy_epoch),
        visibility_generation: Math.max(0, ...visible.map(source => source.generation)),
        dependencies: visible.map(source => ({ kind: "source", id: source.source_id, version: Number(source.head_version) })),
        external_barriers_satisfied: request.read_after?.external_barriers ?? [],
      },
    };
    await client.query(`INSERT INTO context_bundles
        (bundle_id,tenant_id,owner_id,grant_id,entity_id,session_id,turn_id,preparation_revision,request_key,request_hash,bundle_hash,snapshot,metadata,expires_at,consumer_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [bundle.bundle_id, ...scope, bundle.entity_id, ...turn, key, requestHash, bundle.bundle_hash, bundle.snapshot, bundle.metadata, bundle.expires_at,
      bundle.consumer_id]);
    return bundleResponse(bundle, visible);
  });
}

export function validateContext(database: Pool, auth: Credential, request: ValidateRequest, expectedScope?: Scope,
  lifecycle?: LifecycleAdmission, retrievalGate?: RetrievalIndexGate) {
  const journal = lifecycle?.journal;
  if (!journal && request.consumer_id) throw unsupported();
  return withFreshness(database, request.deadline_ms, true, lifecycle, async client => {
    const grant = await contextGrant(client, auth, expectedScope);
    const consumer = journal ? await assertConsumerContext(client, grant, request.consumer_id) : undefined;
    if (!(await readReady(client, grant, request.read_after))) return undefined;
    const indexGeneration = await readRetrievalGeneration(client, retrievalGate);
    const { rows } = await client.query<Bundle>(`SELECT * FROM context_bundles
      WHERE (tenant_id,owner_id,grant_id)=($1,$2,$3) AND bundle_id=ANY($4::text[])`,
    [...scopeValues(grant), grant.grant_id, request.bundle_ids]);
    const indexed = new Map(rows.map(bundle => [bundle.bundle_id, bundle]));
    const results: Array<Record<string, unknown>> = [];
    for (const bundle_id of request.bundle_ids) {
      const bundle = indexed.get(bundle_id);
      if (!bundle || bundle.consumer_id !== (consumer?.consumer_id ?? null)
        || (consumer && consumer.domain !== (bundle.metadata.domain ?? "hydration"))) results.push({ bundle_id, status: "unavailable" });
      else if (expired(bundle)) results.push({ bundle_id, status: "expired", replacement_action: "prepare_new_bundle" });
      else if (!(await currentSources(client, grant, bundle, indexGeneration))) results.push({ bundle_id, status: "invalidated",
        reason_codes: ["dependency_changed"], requires_context_reset: true, replacement_action: "prepare_new_bundle" });
      else results.push({ bundle_id, status: "valid", expires_at: bundle.expires_at.toISOString(),
        visibility_generation: bundle.snapshot.visibility_generation });
    }
    return { results, checked_at: new Date().toISOString(), policy_epoch: Number(grant.policy_epoch) };
  });
}
