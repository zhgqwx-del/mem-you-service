import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { authorize, lockOwner, scopeValues, type Credential, type Grant, type Scope } from "./auth.ts";
import { transaction } from "./db.ts";
import { ApiError, decode, fingerprint, id, invalid, missing, type RecordDomain, type SourceDocument } from "./protocol.ts";

type Action = "access.manage" | "changes.read" | "consumer.ack" | "native_chat.control";
type Client = Scope & { token_hash: string; agent_id: string; actions: string[] };
export type Consumer = Scope & {
  consumer_id: string; grant_id: string; agent_id: string; session_id: string;
  cleanup_token_hash: string; request_hash: string; request_key: string;
  entities: string[]; streams: string[]; domain: RecordDomain; initial_cursor: string; lease_expires_at: Date;
  last_acked: string; delivered_through: string; last_seq: string; revoked: boolean;
};
export type Change = {
  event_type: "source_revised" | "source_erased" | "grant_revoked";
  affected_sources: { source_id: string; source_version: number }[];
  affected_source_group_ids: string[];
  bundle_ids: string[];
  requires_context_reset: true;
  visibility_generation: number;
  policy_epoch: number;
};
type PersistedChange = { change_seq: string; cursor_token: string; event: Change };
type AckResult = ReturnType<typeof describe> & { revoked_bundle_ids: string[] };

export async function publishSourceRevision(
  client: PoolClient, stream: Scope & { stream_id: string },
  source: Pick<SourceDocument, "source_id" | "source_group_id" | "about_entity_id" | "domains">,
  version: number, generation: number, operationId: string,
): Promise<void> {
  // Caller holds the owner lock and publishes the new head and this change in one transaction.
  // This local profile can attribute cleanup to registered, prepared bundle dependencies.
  await client.query(`WITH affected_bundles AS MATERIALIZED (
    SELECT bundle_id,consumer_id FROM context_bundles
    WHERE (tenant_id,owner_id)=($1,$2) AND consumer_id IS NOT NULL AND NOT lifecycle_invalidated
      AND snapshot->'dependencies' @> jsonb_build_array(
        jsonb_build_object('kind','source','id',$6::text,'version',$8::bigint-1))
  ), targets AS MATERIALIZED (
    SELECT c.tenant_id,c.owner_id,c.consumer_id,g.policy_epoch
    FROM lifecycle_consumers c JOIN grants g USING (tenant_id,owner_id,grant_id)
    WHERE (c.tenant_id,c.owner_id)=($1,$2) AND $3=ANY(c.streams) AND $4=ANY(c.entities)
      AND c.domain=ANY($5::text[]) AND NOT c.revoked AND NOT g.revoked
      AND EXISTS (SELECT 1 FROM affected_bundles b WHERE b.consumer_id=c.consumer_id)
    ORDER BY c.consumer_id FOR UPDATE OF c
  ), invalidated AS (
    UPDATE context_bundles b SET lifecycle_invalidated=true FROM targets t JOIN affected_bundles a USING (consumer_id)
    WHERE b.bundle_id=a.bundle_id
    RETURNING b.tenant_id,b.owner_id,b.consumer_id,b.bundle_id
  ), advanced AS (
    UPDATE lifecycle_consumers c SET last_seq=c.last_seq+1 FROM targets t
    WHERE (c.tenant_id,c.owner_id,c.consumer_id)=(t.tenant_id,t.owner_id,t.consumer_id)
    RETURNING c.tenant_id,c.owner_id,c.consumer_id,c.last_seq,t.policy_epoch
  )
  INSERT INTO lifecycle_changes (tenant_id,owner_id,consumer_id,change_seq,cursor_token,source_operation_id,event)
  SELECT c.tenant_id,c.owner_id,c.consumer_id,c.last_seq,gen_random_uuid()::text,$10,
    jsonb_build_object('event_type','source_revised',
      'affected_sources',jsonb_build_array(jsonb_build_object('source_id',$6::text,'source_version',$8::bigint)),
      'affected_source_group_ids',jsonb_build_array($7::text),
      'bundle_ids',coalesce((SELECT jsonb_agg(i.bundle_id ORDER BY i.bundle_id) FROM invalidated i
        WHERE (i.tenant_id,i.owner_id,i.consumer_id)=(c.tenant_id,c.owner_id,c.consumer_id)), '[]'::jsonb),
      'requires_context_reset',true,'visibility_generation',$9::bigint,'policy_epoch',c.policy_epoch)
  FROM advanced c`, [...scopeValues(stream), stream.stream_id, source.about_entity_id, source.domains,
    source.source_id, source.source_group_id, version, generation, operationId]);
}

const names = ["before_turn", "before_model_step", "before_response", "clear_context",
  "invalidate_cache", "change_ack", "persist_tool_receipts"] as const;
const lease = z.number().int().min(30).max(300);
const register = z.object({
  consumer_id: id, agent_id: id, session_id: id,
  capability_profile: z.enum(["local_hydration_lifecycle", "local_weight_lifecycle"]),
  capabilities: z.array(z.enum(names)).length(names.length),
  lease_seconds: lease.default(120),
  protocol_versions: z.object({ memory_api: z.tuple([z.literal("v1")]) }).strict(),
}).strict();
const ack = z.object({
  through_seq: z.number().int().safe().nonnegative(),
  cleared_bundle_ids: z.array(id).max(64),
  context_reset_receipt: z.object({
    host_session_revision: z.number().int().safe().positive(),
    reset_at: z.string().datetime({ offset: true }),
    method: z.literal("session_terminated"),
  }).strict(),
  lease_seconds: lease.optional(),
}).strict();

export function agreeScope(actual: Scope, expected: Scope | undefined) {
  if (expected && (actual.tenant_id !== expected.tenant_id || actual.owner_id !== expected.owner_id)) throw missing();
}

export async function authorizeService(client: PoolClient, auth: Credential, action: Action, expected?: Scope) {
  const { rows } = await client.query<Client>(`SELECT c.* FROM lifecycle_service_clients c
      WHERE c.token_hash=$1 AND NOT EXISTS (SELECT 1 FROM grants g WHERE g.token_hash=c.token_hash)`, [auth.tokenHash]);
  const service = rows[0];
  if (!service || !service.actions.includes(action)) {
    throw new ApiError(403, "ACTION_NOT_ALLOWED", "An independent lifecycle credential is required.");
  }
  agreeScope(service, expected);
  return service;
}

export async function findConsumer(client: PoolClient, scope: Scope, consumerId: string, lock = false) {
  return (await client.query<Consumer>(`SELECT * FROM lifecycle_consumers
    WHERE (tenant_id,owner_id,consumer_id)=($1,$2,$3)${lock ? " FOR UPDATE" : ""}`, [...scopeValues(scope), consumerId])).rows[0];
}

function describe(row: Consumer) {
  return {
    consumer_id: row.consumer_id, last_acked_change_seq: Number(row.last_acked),
    state: row.last_acked !== row.last_seq ? "BLOCKED" : row.revoked ? "DETACHED"
      : row.lease_expires_at.getTime() <= Date.now() ? "REVALIDATION_REQUIRED" : "ACTIVE",
    lease_expires_at: row.lease_expires_at.toISOString(),
  };
}

export async function registerConsumer(database: Pool, auth: Credential, key: string, payload: unknown, expected?: Scope) {
  const input = decode(register, payload);
  if (new Set(input.capabilities).size !== names.length || input.consumer_id !== input.session_id) {
    throw invalid("The local record profile requires all capabilities and the stable session identifier.");
  }
  const requestHash = fingerprint(input);
  const domain = input.capability_profile === "local_weight_lifecycle" ? "health.weight" : "hydration";
  return transaction(database, async client => {
    const grant = await authorize(client, auth, "consumer.manage", true);
    agreeScope(grant, expected);
    if (grant.caller_type !== "trusted_adapter" || input.agent_id !== grant.agent_id || !grant.actions.includes("context.read")
      || !grant.domains.includes(domain) || !grant.entities.length || !grant.streams.length) throw missing();
    await lockOwner(client, grant);
    const scope = scopeValues(grant);
    const cleanup = (await client.query<{ token_hash: string }>(`SELECT c.token_hash FROM lifecycle_service_clients c
      WHERE (c.tenant_id,c.owner_id,c.agent_id)=($1,$2,$3) AND c.actions @> ARRAY['changes.read','consumer.ack']::text[]
      AND NOT EXISTS (SELECT 1 FROM grants g WHERE g.token_hash=c.token_hash)
      ORDER BY c.token_hash LIMIT 2`, [...scope, grant.agent_id])).rows;
    if (cleanup.length !== 1) throw new ApiError(403, "CONSUMER_BINDING_MISMATCH", "A single independent cleanup identity is required.");
    let current = await findConsumer(client, grant, input.consumer_id, true);
    if (current) {
      if (current.grant_id !== grant.grant_id || current.agent_id !== input.agent_id
        || current.cleanup_token_hash !== cleanup[0]!.token_hash || current.session_id !== input.session_id
        || current.domain !== domain || current.request_key !== key || current.request_hash !== requestHash) {
        throw new ApiError(409, "CONSUMER_BINDING_CONFLICT", "The consumer is already bound.");
      }
    } else {
      current = (await client.query<Consumer>(`INSERT INTO lifecycle_consumers
          (tenant_id,owner_id,consumer_id,grant_id,agent_id,session_id,cleanup_token_hash,request_hash,request_key,
           entities,streams,domain,initial_cursor,lease_expires_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,clock_timestamp()+make_interval(secs=>$14))
          RETURNING *`,
      [...scope, input.consumer_id, grant.grant_id, grant.agent_id, input.session_id, cleanup[0]!.token_hash,
        requestHash, key, grant.entities, grant.streams, domain, randomUUID(), input.lease_seconds])).rows[0]!;
    }
    return { ...describe(current), initial_cursor: current.initial_cursor };
  });
}

export async function assertConsumerContext(client: PoolClient, grant: Grant, id: string | undefined,
  sessionId?: string, domain?: RecordDomain) {
  if (id === undefined && !grant.actions.includes("consumer.manage")) return;
  if (!id) throw new ApiError(409, "CONSUMER_CONTEXT_REQUIRED", "Supply the registered consumer.");
  const consumer = await findConsumer(client, grant, id);
  if (!consumer || consumer.grant_id !== grant.grant_id || consumer.agent_id !== grant.agent_id
    || (sessionId !== undefined && consumer.session_id !== sessionId) || (domain !== undefined && consumer.domain !== domain)) {
    throw new ApiError(403, "CONSUMER_BINDING_MISMATCH", "The consumer is not bound to this context.");
  }
  if (describe(consumer).state !== "ACTIVE") {
    throw new ApiError(409, "CONSUMER_REVALIDATION_REQUIRED", "The consumer cannot use protected context.");
  }
  return consumer;
}

async function cleanupConsumer(client: PoolClient, auth: Credential, id: string, action: Action, expected?: Scope) {
  const service = await authorizeService(client, auth, action, expected);
  const row = await findConsumer(client, service, id, true);
  if (!row || row.cleanup_token_hash !== service.token_hash || row.agent_id !== service.agent_id) throw missing();
  return row;
}

export function readChanges(database: Pool, auth: Credential, consumerId: string, cursor: string | undefined, limit: number, expected?: Scope) {
  return transaction(database, async client => {
    const c = await cleanupConsumer(client, auth, consumerId, "changes.read", expected);
    const scope = [...scopeValues(c), consumerId];
    let after = Number(c.last_acked);
    if (cursor !== undefined && cursor !== c.initial_cursor) {
      const prior = (await client.query<{ change_seq: string }>(`SELECT change_seq FROM lifecycle_changes
        WHERE (tenant_id,owner_id,consumer_id,cursor_token)=($1,$2,$3,$4)`, [...scope, cursor])).rows[0];
      if (!prior || Number(prior.change_seq) > Number(c.delivered_through)) {
        throw new ApiError(409, "CURSOR_GAP", "This consumer cursor is not available.");
      }
      after = Math.max(after, Number(prior.change_seq));
    }
    const page = (await client.query<PersistedChange>(`SELECT change_seq,cursor_token,event FROM lifecycle_changes
      WHERE (tenant_id,owner_id,consumer_id)=($1,$2,$3) AND change_seq>$4 ORDER BY change_seq LIMIT $5`,
    [...scope, after, limit])).rows;
    const last = page.at(-1);
    const delivered = last ? Number(last.change_seq) : after;
    if (delivered > Number(c.delivered_through)) {
      await client.query(`UPDATE lifecycle_consumers SET delivered_through=$4
        WHERE (tenant_id,owner_id,consumer_id)=($1,$2,$3)`, [...scope, delivered]);
    }
    const cursorAtBase = after === 0 ? c.initial_cursor : (await client.query<{ cursor_token: string }>(`SELECT cursor_token FROM lifecycle_changes
      WHERE (tenant_id,owner_id,consumer_id,change_seq)=($1,$2,$3,$4)`, [...scope, after])).rows[0]?.cursor_token;
    return {
      changes: page.map(row => ({ change_seq: Number(row.change_seq), ...row.event })),
      next_cursor: last?.cursor_token ?? cursorAtBase ?? c.initial_cursor,
      last_acked_change_seq: Number(c.last_acked),
      delivered_through_seq: delivered, has_more: delivered < Number(c.last_seq),
      lease_expires_at: c.lease_expires_at.toISOString(),
    };
  });
}

export function acknowledgeChanges(database: Pool, auth: Credential, consumerId: string, key: string, payload: unknown, expected?: Scope) {
  const input = decode(ack, payload);
  const requestHash = fingerprint(input);
  const claimed = new Set(input.cleared_bundle_ids);
  if (claimed.size !== input.cleared_bundle_ids.length || Date.parse(input.context_reset_receipt.reset_at) > Date.now() + 30_000) {
    throw invalid("Invalid cleanup receipt.");
  }
  return transaction(database, async client => {
    const c = await cleanupConsumer(client, auth, consumerId, "consumer.ack", expected);
    const scope = [...scopeValues(c), consumerId];
    const existing = (await client.query<{ request_hash: string; result: AckResult }>(`SELECT request_hash,result FROM lifecycle_acks
      WHERE (tenant_id,owner_id,consumer_id,request_key)=($1,$2,$3,$4)`, [...scope, key])).rows[0];
    if (existing) {
      if (existing.request_hash !== requestHash) throw new ApiError(409, "IDEMPOTENCY_PAYLOAD_MISMATCH", "The receipt key is already bound.");
      return existing.result;
    }
    const end = input.through_seq;
    const start = Number(c.last_acked);
    if (end > Number(c.delivered_through)) throw new ApiError(409, "ACK_AHEAD_OF_DELIVERY", "The change was not delivered.");
    const changes = (await client.query<{ event: Change }>(`SELECT event FROM lifecycle_changes
      WHERE (tenant_id,owner_id,consumer_id)=($1,$2,$3) AND change_seq>$4 AND change_seq<=$5 ORDER BY change_seq`,
    [...scope, start, end])).rows;
    if (end <= start || changes.length !== end - start) throw new ApiError(409, "ACK_GAP", "A contiguous delivery receipt is required.");
    const required = new Set(changes.flatMap(row => row.event.bundle_ids));
    if (required.size !== claimed.size || [...required].some(id => !claimed.has(id))) {
      throw new ApiError(409, "CONTEXT_RESET_REQUIRED", "Clear every affected bundle before acknowledging.");
    }
    const next = (await client.query<Consumer>(`UPDATE lifecycle_consumers SET last_acked=$4,
      lease_expires_at=CASE WHEN $5::int IS NULL THEN lease_expires_at ELSE clock_timestamp()+make_interval(secs=>$5) END
      WHERE (tenant_id,owner_id,consumer_id)=($1,$2,$3) RETURNING *`, [...scope, end, input.lease_seconds ?? null])).rows[0]!;
    const result: AckResult = { ...describe(next), revoked_bundle_ids: [...required] };
    await client.query(`INSERT INTO lifecycle_acks (tenant_id,owner_id,consumer_id,request_key,request_hash,receipt,result)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`, [...scope, key, requestHash, input.context_reset_receipt, result]);
    return result;
  });
}
