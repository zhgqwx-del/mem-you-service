import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { authorize, lockOwner, scopeValues, type Credential, type Grant, type Scope } from "./auth.ts";
import { transaction } from "./db.ts";
import { authorizeService } from "./lifecycle-consumers.ts";
import { nativeChatControlKind, type ControlIntent, type ControlJournal } from "./lifecycle-journal.ts";
import type { LifecycleFault } from "./lifecycle-operations.ts";
import { ApiError, decode, fingerprint, id, invalid, missing, NATIVE_CHAT_DOMAIN } from "./protocol.ts";

const coordinates = z.object({ source_system_id: id, conversation_id: id }).strict();
const control = coordinates.extend({
  control_event_id: id, control_kind: nativeChatControlKind, control_generation: z.union([z.literal(1), z.literal(2)]),
  control_position: id,
});
const deletionPage = z.object({ source_system_id: id, after_conversation_id: id.optional() }).strict();
const pageSize = 100;
type Coordinates = z.infer<typeof coordinates>;
type NativeIntent = Extract<ControlIntent, { action: "native_chat_control" }>;
type ControlReceipt = {
  control_event_id: string; control_generation: number; operation_id: string; local_enforced: true;
};

function generationFor(kind: NativeIntent["controlKind"]) {
  return kind === "deleted" ? 2 : 1;
}

export async function requireNativeChatRegistration(client: PoolClient, grant: Grant, scope: Scope, systemId: string, entityId?: string) {
  if (grant.tenant_id !== scope.tenant_id || grant.owner_id !== scope.owner_id || grant.caller_type !== "trusted_adapter"
    || grant.domains.length !== 1 || grant.domains[0] !== NATIVE_CHAT_DOMAIN) throw missing();
  const registration = await client.query(`SELECT 1 FROM native_chat_registrations
    WHERE (tenant_id,owner_id,grant_id,source_system_id)=($1,$2,$3,$4) AND entity_id=ANY($5)
      AND ($6::text IS NULL OR entity_id=$6) FOR SHARE`,
  [...scopeValues(grant), grant.grant_id, systemId, grant.entities, entityId ?? null]);
  if (!registration.rowCount) throw missing();
}

async function requireNativeController(client: PoolClient, auth: Credential, scope: Scope, systemId: string) {
  const service = await authorizeService(client, auth, "native_chat.control", scope);
  // Keep the control credential independent from the writer's active authorization.
  const registered = await client.query(`SELECT 1 FROM native_chat_registrations r
    JOIN grants g USING (tenant_id,owner_id,grant_id)
    WHERE (r.tenant_id,r.owner_id,r.source_system_id,g.agent_id)=($1,$2,$3,$4)
      AND g.caller_type='trusted_adapter' AND g.actions @> ARRAY['source.write']::text[]
      AND g.domains=ARRAY[$5]::text[] AND r.entity_id=ANY(g.entities)`,
  [...scopeValues(service), systemId, service.agent_id, NATIVE_CHAT_DOMAIN]);
  if (!registered.rowCount) throw missing();
  return service;
}

async function gate(client: PoolClient, scope: Scope, origin: Coordinates) {
  return (await client.query<{ control_generation: string }>(`SELECT control_generation FROM native_chat_gates
    WHERE (tenant_id,owner_id,source_system_id,conversation_id)=($1,$2,$3,$4)`,
  [...scopeValues(scope), origin.source_system_id, origin.conversation_id])).rows[0];
}

export async function assertNativeChatOpen(client: PoolClient, scope: Scope, origin: Coordinates) {
  if (await nativeChatSuppressed(client, scope, origin)) {
    throw new ApiError(410, "SOURCE_TOMBSTONED", "The registered chat conversation cannot accept messages.");
  }
}

export async function nativeChatSuppressed(client: PoolClient, scope: Scope, origin: Coordinates): Promise<boolean> {
  return !!(await gate(client, scope, origin));
}

export function checkNativeChat(database: Pool, auth: Credential, payload: unknown, scope: Scope) {
  const origin = decode(coordinates, payload);
  return transaction(database, async client => {
    const grant = await authorize(client, auth, "source.write", true);
    await requireNativeChatRegistration(client, grant, scope, origin.source_system_id);
    await lockOwner(client, grant);
    return { status: await gate(client, grant, origin) ? "suppressed" : "active" };
  });
}

export function listDeletedNativeChats(database: Pool, auth: Credential, payload: unknown, scope: Scope) {
  const page = decode(deletionPage, payload);
  return transaction(database, async client => {
    const service = await requireNativeController(client, auth, scope, page.source_system_id);
    const rows = (await client.query<{ conversation_id: string }>(`SELECT conversation_id FROM native_chat_gates
      WHERE (tenant_id,owner_id,source_system_id)=($1,$2,$3)
        AND control_kind='deleted' AND conversation_id>$4
      ORDER BY conversation_id LIMIT $5`,
    [...scopeValues(service), page.source_system_id, page.after_conversation_id ?? "", pageSize + 1])).rows;
    const conversation_ids = rows.slice(0, pageSize).map(row => row.conversation_id);
    return {
      conversation_ids,
      ...(rows.length > pageSize ? { next_after_conversation_id: conversation_ids.at(-1) } : {}),
    };
  }, true);
}

async function scrubNativeChat(client: PoolClient, intent: NativeIntent) {
  await client.query(`WITH affected AS (
      SELECT source_id FROM native_chat_origins
      WHERE (tenant_id,owner_id,source_system_id,conversation_id)=($1,$2,$3,$4)
    ), suppressed_jobs AS (
      UPDATE native_chat_derivation_jobs SET status='suppressed'
      WHERE (tenant_id,owner_id)=($1,$2) AND source_id IN (SELECT source_id FROM affected) AND status='pending'
    ), scrubbed_sources AS (
      UPDATE source_revisions SET document=$5
      WHERE (tenant_id,owner_id)=($1,$2) AND source_id IN (SELECT source_id FROM affected)
    ), closed_links AS (
      UPDATE evidence_links SET selector='{}'::jsonb,state='invalid'
      WHERE (tenant_id,owner_id)=($1,$2)
        AND (source_id IN (SELECT source_id FROM affected) OR external_source_id IN (SELECT source_id FROM affected))
    ), derived_memories AS (
      UPDATE memories SET erased=true WHERE (tenant_id,owner_id)=($1,$2) AND memory_id IN (
        SELECT memory_id FROM memory_revisions WHERE (tenant_id,owner_id)=($1,$2)
          AND source_id IN (SELECT source_id FROM affected)
      ) RETURNING memory_id
    )
    UPDATE memory_revisions SET document='{}'::jsonb
    WHERE (tenant_id,owner_id)=($1,$2) AND memory_id IN (SELECT memory_id FROM derived_memories)`,
  [...scopeValues(intent), intent.sourceSystemId, intent.conversationId,
    JSON.stringify({ lifecycle: intent.controlKind === "deleted" ? "deleted" : "retracted" })]);
}

export async function applyNativeChatControl(client: PoolClient, intent: NativeIntent, beforeApply?: () => Promise<void>) {
  await lockOwner(client, intent);
  const tuple = scopeValues(intent);
  const prior = (await client.query<{ request_hash: string; result: ControlReceipt }>(`
    SELECT request_hash,result FROM lifecycle_operations
    WHERE (tenant_id,owner_id,request_key)=($1,$2,$3) AND action='native_chat_control'`,
  [...tuple, intent.requestKey])).rows[0];
  if (prior) {
    if (prior.request_hash !== intent.requestHash) {
      throw new ApiError(409, "IDEMPOTENCY_PAYLOAD_MISMATCH", "The native chat event is already bound.");
    }
    return prior.result;
  }
  if (intent.generation !== generationFor(intent.controlKind)) throw invalid("Invalid native chat control generation.");
  const origin = { source_system_id: intent.sourceSystemId, conversation_id: intent.conversationId };
  const current = await gate(client, intent, origin);
  if (current && Number(current.control_generation) >= intent.generation) {
    throw new ApiError(409, "SOURCE_CONTROL_GENERATION_STALE", "The native chat control generation is no longer current.");
  }
  await beforeApply?.();
  const result: ControlReceipt = {
    control_event_id: intent.requestKey, control_generation: intent.generation, operation_id: intent.operationId, local_enforced: true,
  };
  await client.query(`INSERT INTO lifecycle_operations
    (operation_id,tenant_id,owner_id,actor_id,action,request_key,request_hash,result) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
  [intent.operationId, ...tuple, intent.actorId, intent.action, intent.requestKey, intent.requestHash, result]);
  await client.query(`INSERT INTO native_chat_gates
    (tenant_id,owner_id,source_system_id,conversation_id,control_kind,control_generation,operation_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id,owner_id,source_system_id,conversation_id)
    DO UPDATE SET control_kind=EXCLUDED.control_kind,control_generation=EXCLUDED.control_generation,operation_id=EXCLUDED.operation_id`,
  [...tuple, intent.sourceSystemId, intent.conversationId, intent.controlKind, intent.generation, intent.operationId]);
  await scrubNativeChat(client, intent);
  return result;
}

export function controlNativeChat(database: Pool, journal: ControlJournal, auth: Credential, key: string,
  payload: unknown, scope: Scope, fault?: LifecycleFault) {
  const input = decode(control, payload);
  if (key !== input.control_event_id) throw invalid("Use the native chat event ID as the idempotency key.");
  return transaction(database, async client => {
    const service = await requireNativeController(client, auth, scope, input.source_system_id);
    const intent: NativeIntent = {
      tenant_id: service.tenant_id, owner_id: service.owner_id, action: "native_chat_control", operationId: randomUUID(),
      actorId: service.token_hash, requestKey: key, requestHash: fingerprint(input),
      sourceSystemId: input.source_system_id, conversationId: input.conversation_id, controlKind: input.control_kind,
      generation: input.control_generation, position: input.control_position,
    };
    return applyNativeChatControl(client, intent, async () => {
      await journal.append(intent);
      fault?.("afterLifecycleIntent");
    });
  });
}
