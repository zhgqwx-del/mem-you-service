import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { authorize, checkScope, lockOwner, scopeValues, type Credential, type Grant } from "./auth.ts";
import { transaction } from "./db.ts";
import { ApiError, decode, fingerprint, id, missing } from "./protocol.ts";
import { bindRetry, insertOperation, lookupRetry, type Receipt, type StoredSource } from "./sources.ts";

const memoryDomains = ["hydration"];
const rememberRoute = "/v1/memories:remember";
const sourceRef = z.object({ source_id: id, source_version: z.number().int().safe().positive() }).strict();
const projection = z.object({
  content: z.object({ structured: z.object({
    schema_id: z.literal("hydration.beverage"), schema_version: z.literal(1),
    data: z.object({ value: z.string().min(1).max(32), unit: z.literal("ml"), beverage_kind: z.literal("water") }).strict(),
  }).strict() }).strict(),
  domains: z.tuple([z.literal("hydration")]),
  source_refs: z.tuple([sourceRef]),
}).strict();
const initial = projection.extend({
  memory_id: id,
  expected_memory_version: z.literal(0),
  about_entity_id: id,
  source_group_id: id,
  memory_kind: z.literal("fact_evidence"),
  authority_kind: z.literal("user_reported"),
});
const correction = z.object({
  expected_memory_version: z.number().int().safe().positive(),
  revision_kind: z.literal("correction"),
  replacement: projection,
  supporting_source_refs: z.tuple([sourceRef]),
  reason_code: z.enum(["user_correction", "source_revision", "state_changed", "unsupported_inference"]),
}).strict();

type Projection = z.infer<typeof projection>;
type Memory = { memory_id: string; entity_id: string; source_group_id: string; head_version: string; erased?: boolean };

type Source = { entity_id: string; domains: string[]; group_id: string; head_version: string; document: StoredSource };
const conflict = () => new ApiError(409, "VERSION_CONFLICT", "The recorded dependency or memory version has changed.");
const invalidEvidence = () => new ApiError(422, "INVALID_EVIDENCE_RELATION", "The confirmed source does not support this memory projection.");

async function memoryGrant(client: PoolClient, auth: Credential, action: "memory.write" | "memory.revise"): Promise<Grant> {
  const grant = await authorize(client, auth, action, true);
  if (grant.caller_type !== "trusted_adapter") {
    throw new ApiError(403, "ACTION_NOT_ALLOWED", "Only a trusted adapter can change this memory.");
  }
  await lockOwner(client, grant);
  return grant;
}

async function assertSource(client: PoolClient, grant: Grant, memory: Pick<Memory, "entity_id" | "source_group_id">, candidate: Projection) {
  const ref = candidate.source_refs[0];
  const source = (await client.query<Source>(`SELECT s.entity_id,s.domains,s.group_id,s.head_version,r.document
    FROM sources s JOIN source_revisions r
      ON (r.tenant_id,r.owner_id,r.source_id,r.version)=(s.tenant_id,s.owner_id,s.source_id,s.head_version)
    WHERE (s.tenant_id,s.owner_id,s.source_id)=($1,$2,$3) AND s.kind='user_input'`,
  [...scopeValues(grant), ref.source_id])).rows[0];
  if (!source) throw missing();
  checkScope(grant, source);
  if (Number(source.head_version) !== ref.source_version || source.document.lifecycle !== "active") throw conflict();
  if (source.entity_id !== memory.entity_id || source.group_id !== memory.source_group_id
    || source.document.authority_kind !== "user_reported" || source.domains.length !== 1 || source.domains[0] !== "hydration"
    || !source.document.content?.structured
    || fingerprint(source.document.content.structured) !== fingerprint(candidate.content.structured)) throw invalidEvidence();
}

async function writeMemoryRevision(client: PoolClient, grant: Grant, memory: Omit<Memory, "head_version">, candidate: Projection,
  version: number, key: string, requestHash: string, route: string): Promise<Receipt> {
  const ref = candidate.source_refs[0];
  const result: Receipt = {
    operation_id: randomUUID(), status: "applied", memory_id: memory.memory_id, memory_version: version,
    authority_kind: "user_reported", lifecycle: "active", projection_status: "supported", business_record_status: "not_asserted",
    write_token: randomUUID(), ...(version > 1 ? { invalidated_memory_versions: [version - 1] } : {}),
  };
  const scope = scopeValues(grant);
  await insertOperation(client, grant, { entity_id: memory.entity_id, domains: memoryDomains }, result);
  await client.query(`INSERT INTO memory_revisions
    (tenant_id,owner_id,memory_id,version,source_id,source_version,operation_id,document)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
  [...scope, memory.memory_id, version, ref.source_id, ref.source_version, result.operation_id, candidate.content]);
  await bindRetry(client, grant, key, requestHash, result.operation_id, route);
  return result;
}

export function rememberHydration(database: Pool, auth: Credential, key: string, body: unknown) {
  const input = decode(initial, body);
  const requestHash = fingerprint(input);
  return transaction(database, async client => {
    const grant = await memoryGrant(client, auth, "memory.write");
    const memory = { memory_id: input.memory_id, entity_id: input.about_entity_id, source_group_id: input.source_group_id };
    checkScope(grant, { entity_id: memory.entity_id, domains: memoryDomains });
    const prior = await lookupRetry(client, grant, key, requestHash, rememberRoute);
    await assertSource(client, grant, memory, input);
    if (prior) return prior;
    const scope = scopeValues(grant);
    const native = await client.query(`SELECT 1 FROM native_chat_memory_slots n JOIN memories m USING (tenant_id,owner_id,memory_id)
      WHERE (n.tenant_id,n.owner_id)=($1,$2) AND (n.memory_id=$3 OR (m.entity_id,m.source_group_id)=($4,$5))`,
    [...scope, memory.memory_id, memory.entity_id, memory.source_group_id]);
    if (native.rowCount) throw missing();
    const existing = (await client.query<{ entity_id: string }>(`SELECT entity_id FROM memories
      WHERE (tenant_id,owner_id,memory_id)=($1,$2,$3)`, [...scope, memory.memory_id])).rows[0];
    if (existing) {
      checkScope(grant, { entity_id: existing.entity_id, domains: memoryDomains });
      throw conflict();
    }
    const inserted = await client.query(`INSERT INTO memories (tenant_id,owner_id,memory_id,entity_id,source_group_id,head_version)
      VALUES ($1,$2,$3,$4,$5,1) ON CONFLICT (tenant_id,owner_id,entity_id,source_group_id) DO NOTHING`,
    [...scope, memory.memory_id, memory.entity_id, memory.source_group_id]);
    if (inserted.rowCount !== 1) throw new ApiError(409, "MEMORY_SLOT_CONFLICT", "The source group already has a memory.");
    return writeMemoryRevision(client, grant, memory, input, 1, key, requestHash, rememberRoute);
  });
}

export function reviseHydration(database: Pool, auth: Credential, key: string, memoryId: string, body: unknown) {
  const input = decode(correction, body);
  const requestHash = fingerprint(input);
  const route = `/v1/memories/${memoryId}:revise`;
  return transaction(database, async client => {
    const grant = await memoryGrant(client, auth, "memory.revise");
    const scope = scopeValues(grant);
    const memory = (await client.query<Memory>(`SELECT memory_id,entity_id,source_group_id,head_version,erased FROM memories m
      WHERE (m.tenant_id,m.owner_id,m.memory_id)=($1,$2,$3)
        AND NOT EXISTS (SELECT 1 FROM native_chat_memory_slots n
          WHERE (n.tenant_id,n.owner_id,n.memory_id)=(m.tenant_id,m.owner_id,m.memory_id))`, [...scope, memoryId])).rows[0];
    if (!memory || memory.erased) throw missing();
    checkScope(grant, { entity_id: memory.entity_id, domains: memoryDomains });
    const prior = await lookupRetry(client, grant, key, requestHash, route);
    if (fingerprint(input.replacement.source_refs) !== fingerprint(input.supporting_source_refs)) throw invalidEvidence();
    await assertSource(client, grant, memory, input.replacement);
    if (prior) return prior;
    const updated = (await client.query<{ head_version: string }>(`UPDATE memories SET head_version=head_version+1
      WHERE (tenant_id,owner_id,memory_id)=($1,$2,$3) AND head_version=$4 RETURNING head_version`,
    [...scope, memoryId, input.expected_memory_version])).rows[0];
    if (!updated) throw conflict();
    return writeMemoryRevision(client, grant, memory, input.replacement, Number(updated.head_version), key, requestHash, route);
  });
}
