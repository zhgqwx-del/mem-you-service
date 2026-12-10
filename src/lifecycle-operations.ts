import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { authorize, checkScope, lockOwner, scopeValues, type Credential, type Scope } from "./auth.ts";
import { transaction } from "./db.ts";
import { authorizeService, agreeScope, type Change, type Consumer } from "./lifecycle-consumers.ts";
import type { ControlIntent, ControlJournal } from "./lifecycle-journal.ts";
import { applyNativeChatControl } from "./native-chat-lifecycle.ts";
import { ApiError, decode, fingerprint, id, missing } from "./protocol.ts";

const forgetSchema = z.object({
  action: z.literal("apply").default("apply"),
  mode: z.literal("erase"),
  targets: z.object({ source_ids: z.tuple([id]) }).strict(),
  reason_code: z.literal("user_requested"),
}).strict();
const accessSchema = z.object({
  grant_id: id,
  expected_policy_epoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER - 1),
  status: z.literal("revoked"),
}).strict();

type Source = {
  source_id: string; group_id: string; entity_id: string; stream_id: string; system_id: string; record_id: string;
  domains: string[]; head_version: string;
};
type RecordControlIntent = Exclude<ControlIntent, { action: "native_chat_control" }>;
type RecordControlAction = RecordControlIntent["action"];
type ControlRow = {
  operation_id: string; entity_id: string | null; stream_id: string | null;
  operation_kind: string; action: RecordControlAction; result: Record<string, unknown>; request_hash: string;
};
export type LifecycleFault = (point: "afterLifecycleIntent") => void;

async function existing(client: PoolClient, intent: Pick<ControlIntent, "tenant_id" | "owner_id" | "actorId" | "action" | "requestKey" | "requestHash">) {
  const found = (await client.query<ControlRow>(`SELECT * FROM lifecycle_operations
    WHERE (tenant_id,owner_id,actor_id,action,request_key)=($1,$2,$3,$4,$5)`,
  [...scopeValues(intent), intent.actorId, intent.action, intent.requestKey])).rows[0];
  if (found && found.request_hash !== intent.requestHash) {
    throw new ApiError(409, "IDEMPOTENCY_PAYLOAD_MISMATCH", "The lifecycle operation key is already bound.");
  }
  return found;
}

async function progress(client: PoolClient, action: RecordControlAction, result: Record<string, unknown>) {
  const { rows } = await client.query<{ required: number; acknowledged: number }>(`SELECT COUNT(*)::int AS required,
    COUNT(*) FILTER (WHERE c.last_acked>=d.change_seq)::int AS acknowledged FROM lifecycle_changes d
    JOIN lifecycle_consumers c ON (c.tenant_id,c.owner_id,c.consumer_id)=(d.tenant_id,d.owner_id,d.consumer_id)
    WHERE d.operation_id=$1`, [result.operation_id]);
  const { required, acknowledged } = rows[0]!;
  const cleanup = acknowledged === required ? "completed" : "pending";
  return {
    ...result, operation_kind: action === "source_erased" ? "forget" : "access_apply",
    stages: { canonical: "applied", consumer_cleanup: cleanup, ...(action === "source_erased" ? { purge: "completed" } : {}) },
    consumer_cleanup: { status: cleanup, required_consumers: required,
      acknowledged_consumers: acknowledged, uncontrolled_consumers_present: true },
  };
}

export async function observeLifecycleOperation(database: Pool, auth: Credential, operationId: string) {
  return transaction(database, async client => {
    const row = (await client.query<ControlRow>(
      "SELECT * FROM lifecycle_operations WHERE operation_id=$1 AND action<>'native_chat_control'", [operationId])).rows[0];
    if (!row) return;
    const grant = await authorize(client, auth, "operation.read");
    const scoped = (await client.query("SELECT 1 FROM lifecycle_operations WHERE operation_id=$1 AND (tenant_id,owner_id)=($2,$3)",
      [operationId, ...scopeValues(grant)])).rowCount;
    if (!scoped) throw missing();
    if (row.entity_id) checkScope(grant, { entity_id: row.entity_id, stream_id: row.stream_id, domains: ["hydration"] });
    else if (!grant.actions.includes("memory.erase")) throw missing();
    return progress(client, row.action, row.result);
  }, true);
}

async function source(client: PoolClient, scope: Scope, identifier: string) {
  return (await client.query<Source>(`SELECT s.source_id,s.group_id,s.entity_id,s.domains,s.head_version,
       b.stream_id,b.system_id,b.record_id FROM sources s JOIN external_bindings b
       ON (s.tenant_id,s.owner_id,s.source_id)=(b.tenant_id,b.owner_id,b.source_id)
       WHERE (s.tenant_id,s.owner_id,s.source_id)=($1,$2,$3) AND s.kind='external_record'
         AND s.domains=ARRAY['hydration']::text[]`, [...scopeValues(scope), identifier])).rows[0];
}

async function emitChange(client: PoolClient, consumer: Consumer, intent: RecordControlIntent, generation: number,
  sourceVersion: number, policyEpoch: number) {
  const scope = [...scopeValues(consumer), consumer.consumer_id];
  const { rows } = await client.query<{ bundle_id: string }>(`UPDATE context_bundles SET lifecycle_invalidated=true
    WHERE (tenant_id,owner_id,consumer_id)=($1,$2,$3) AND NOT lifecycle_invalidated RETURNING bundle_id`, scope);
  const scoped = intent.action === "source_erased";
  const event: Change = {
    event_type: intent.action,
    affected_sources: scoped ? [{ source_id: intent.sourceId, source_version: sourceVersion }] : [],
    affected_source_group_ids: scoped ? [intent.sourceGroupId] : [],
    bundle_ids: rows.map(row => row.bundle_id),
    requires_context_reset: true,
    visibility_generation: generation, policy_epoch: policyEpoch,
  };
  const next = Number(consumer.last_seq) + 1;
  await client.query(`UPDATE lifecycle_consumers SET last_seq=$4,revoked=revoked OR $5
    WHERE (tenant_id,owner_id,consumer_id)=($1,$2,$3)`, [...scope, next, !scoped]);
  await client.query(`INSERT INTO lifecycle_changes (tenant_id,owner_id,consumer_id,change_seq,cursor_token,operation_id,event)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`, [...scope, next, randomUUID(), intent.operationId, event]);
}

async function purgeSource(client: PoolClient, intent: Extract<ControlIntent, { action: "source_erased" }>) {
  const coordinates = [...scopeValues(intent), intent.sourceId];
  await client.query(`INSERT INTO lifecycle_erased_sources
    (tenant_id,owner_id,source_id,source_group_id,entity_id,stream_id,system_id,record_id,operation_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
  [...coordinates, intent.sourceGroupId, intent.entityId, intent.streamId, intent.systemId, intent.recordId, intent.operationId]);
  await client.query(`UPDATE source_revisions SET document='{"lifecycle":"deleted"}'::jsonb
    WHERE (tenant_id,owner_id,source_id)=($1,$2,$3)`, coordinates);
  await client.query(`UPDATE inbox SET document=(document - ARRAY['content','input_evidence_refs','input_origin_binding',
    'occurred','recorded_at','timezone','source_attestation']::text[]) || '{"lifecycle":"retracted"}'::jsonb
    WHERE (tenant_id,owner_id)=($1,$2) AND (document->>'source_id'=$3
      OR (document#>>'{external_record_ref,system_id}'=$4 AND document#>>'{external_record_ref,record_id}'=$5))`,
  [...coordinates, intent.systemId, intent.recordId]);
  await client.query(`UPDATE evidence_links SET selector='{}'::jsonb,state='invalid'
    WHERE (tenant_id,owner_id)=($1,$2) AND (source_id=$3 OR external_source_id=$3)`, coordinates);
  await client.query(`UPDATE memories m SET erased=true FROM memory_revisions d
    WHERE (m.tenant_id,m.owner_id,m.memory_id)=(d.tenant_id,d.owner_id,d.memory_id)
      AND (d.tenant_id,d.owner_id,d.source_id)=($1,$2,$3)`, coordinates);
  await client.query(`UPDATE memory_revisions d SET document='{}'::jsonb FROM memories m
    WHERE (d.tenant_id,d.owner_id,d.memory_id)=(m.tenant_id,m.owner_id,m.memory_id)
      AND (d.tenant_id,d.owner_id)=($1,$2) AND m.erased`, scopeValues(intent));
}

export async function applyLifecycleIntent(client: PoolClient, intent: ControlIntent) {
  if (intent.action === "native_chat_control") return applyNativeChatControl(client, intent);
  const previous = (await client.query<ControlRow>(
    "SELECT * FROM lifecycle_operations WHERE operation_id=$1 AND action<>'native_chat_control'", [intent.operationId])).rows[0];
  if (previous) return progress(client, previous.action, previous.result);
  await lockOwner(client, intent);
  const scoped = intent.action === "source_erased";
  const scope = scopeValues(intent);
  const result = scoped ? {
    operation_id: intent.operationId, status: "applied", local_enforced: true, purge_status: "completed",
    resolved_targets: { source_ids: [intent.sourceId] }, external_business_data_deleted: false,
    scope_statement: "Memory mirrors and registered local consumers only.",
  } : { operation_id: intent.operationId, grant_id: intent.grantId, policy_epoch: intent.epoch,
    status: "revoked", local_enforced: true };
  await client.query(`INSERT INTO lifecycle_operations
    (operation_id,tenant_id,owner_id,actor_id,action,request_key,request_hash,entity_id,stream_id,result)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
  [intent.operationId, ...scope, intent.actorId, intent.action, intent.requestKey, intent.requestHash,
    scoped ? intent.entityId : null, scoped ? intent.streamId : null, result]);
  let consumers: Consumer[];
  let sourceVersion = 1;
  if (scoped) {
    const head = await source(client, intent, intent.sourceId);
    sourceVersion = Number(head?.head_version ?? "1");
    await purgeSource(client, intent);
    consumers = (await client.query<Consumer>(`SELECT * FROM lifecycle_consumers
      WHERE (tenant_id,owner_id)=($1,$2) AND $3=ANY(entities) AND $4=ANY(streams) ORDER BY consumer_id FOR UPDATE`,
    [...scope, intent.entityId, intent.streamId])).rows;
  } else {
    await client.query(`UPDATE grants SET revoked=true,policy_epoch=GREATEST(policy_epoch,$4)
      WHERE (tenant_id,owner_id,grant_id)=($1,$2,$3)`, [...scope, intent.grantId, intent.epoch]);
    await client.query(`INSERT INTO lifecycle_revoked_grants (tenant_id,owner_id,grant_id,policy_epoch,operation_id)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id,owner_id,grant_id)
      DO UPDATE SET policy_epoch=GREATEST(lifecycle_revoked_grants.policy_epoch,EXCLUDED.policy_epoch)`,
    [...scope, intent.grantId, intent.epoch, intent.operationId]);
    consumers = (await client.query<Consumer>(`SELECT * FROM lifecycle_consumers
      WHERE (tenant_id,owner_id,grant_id)=($1,$2,$3) ORDER BY consumer_id FOR UPDATE`, [...scope, intent.grantId])).rows;
  }
  const generation = Number((await client.query<{ value: string }>("SELECT nextval('visibility_generation_seq') AS value")).rows[0]!.value);
  for (const consumer of consumers) {
    const current = scoped ? (await client.query<{ policy_epoch: string }>(`SELECT policy_epoch FROM grants
      WHERE (tenant_id,owner_id,grant_id)=($1,$2,$3)`, [...scope, consumer.grant_id])).rows[0] : undefined;
    await emitChange(client, consumer, intent, generation, sourceVersion, scoped ? Number(current?.policy_epoch ?? "0") : intent.epoch);
  }
  return progress(client, intent.action, result);
}

export function eraseSource(database: Pool, journal: ControlJournal, auth: Credential, key: string, payload: unknown,
  expected?: Scope, fault?: LifecycleFault) {
  const input = decode(forgetSchema, payload);
  return transaction(database, async client => {
    const grant = await authorize(client, auth, "memory.erase", true);
    agreeScope(grant, expected);
    if (grant.caller_type !== "trusted_adapter") throw missing();
    const info = await source(client, grant, input.targets.source_ids[0]);
    if (!info) throw missing();
    checkScope(grant, info);
    const intent: ControlIntent = { ...scopeOf(grant), operationId: randomUUID(), actorId: grant.grant_id,
      requestKey: key, requestHash: fingerprint(input), action: "source_erased", sourceId: info.source_id,
      sourceGroupId: info.group_id, entityId: info.entity_id, streamId: info.stream_id, systemId: info.system_id, recordId: info.record_id };
    const prior = await existing(client, intent);
    if (prior) return progress(client, prior.action, prior.result);
    const erased = await client.query(`SELECT 1 FROM lifecycle_erased_sources WHERE (tenant_id,owner_id,source_id)=($1,$2,$3)`,
      [...scopeValues(grant), info.source_id]);
    if (erased.rowCount) throw new ApiError(409, "SOURCE_ALREADY_ERASED", "This source already has an erasure operation.");
    await journal.append(intent);
    fault?.("afterLifecycleIntent");
    return applyLifecycleIntent(client, intent);
  });
}

function scopeOf(scope: Scope): Scope {
  return { tenant_id: scope.tenant_id, owner_id: scope.owner_id };
}

export function revokeGrant(database: Pool, journal: ControlJournal, auth: Credential, key: string, payload: unknown,
  expected?: Scope, fault?: LifecycleFault) {
  const input = decode(accessSchema, payload);
  return transaction(database, async client => {
    const issuer = await authorizeService(client, auth, "access.manage", expected);
    const intent: ControlIntent = { ...scopeOf(issuer), operationId: randomUUID(), actorId: issuer.token_hash,
      requestKey: key, requestHash: fingerprint(input), action: "grant_revoked", grantId: input.grant_id,
      epoch: input.expected_policy_epoch + 1 };
    const prior = await existing(client, intent);
    if (prior) return progress(client, prior.action, prior.result);
    const target = (await client.query<{ policy_epoch: string; revoked: boolean }>(`SELECT policy_epoch,revoked FROM grants
      WHERE (tenant_id,owner_id,grant_id,agent_id)=($1,$2,$3,$4) FOR UPDATE`,
    [...scopeValues(issuer), input.grant_id, issuer.agent_id])).rows[0];
    if (!target) throw missing();
    if (target.revoked || Number(target.policy_epoch) !== input.expected_policy_epoch) {
      throw new ApiError(409, "POLICY_EPOCH_STALE", "The grant version is no longer current.");
    }
    await journal.append(intent);
    fault?.("afterLifecycleIntent");
    return applyLifecycleIntent(client, intent);
  });
}
