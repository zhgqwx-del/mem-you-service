import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { assertGrant, authorize, authorizeStored, checkScope, lockOwner, scopeValues,
  type Credential, type Descriptor, type Grant, type Scope } from "./auth.ts";
import { transaction } from "./db.ts";
import { nativeChatSuppressed, requireNativeChatRegistration } from "./native-chat-lifecycle.ts";
import { ApiError, decode, fingerprint, id, missing, NATIVE_CHAT_DOMAIN } from "./protocol.ts";
import { insertOperation, type Fault, type Receipt, type StoredSource } from "./sources.ts";

const kinds = {
  "陈述": "fact_evidence",
  "偏好": "explicit_preference",
  "约束": "explicit_constraint",
  "待办": "unresolved_item",
} as const;
type MemoryKind = typeof kinds[keyof typeof kinds];
const nativeDomains = [NATIVE_CHAT_DOMAIN];
const slotName = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const evidence = z.object({
  source_system_id: id,
  conversation_id: id,
  slot: slotName,
  version: z.number().int().safe().positive(),
}).strict();

function validValue(value: string): boolean {
  return value.length > 0 && Buffer.byteLength(value, "utf8") <= 160 && value.isWellFormed()
    && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value);
}

const projection = z.object({
  structured: z.object({
    schema_id: z.literal("conversation.native-declaration"),
    schema_version: z.literal(1),
    data: z.object({ value: z.string().refine(validValue) }).strict(),
  }).strict(),
}).strict();

type Declaration = { slot: string; kind: MemoryKind; value: string; expectedVersion: number };
function parseDeclaration(text: string | undefined): Declaration | undefined {
  if (!text || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text)) return;
  const match = /^(记住|更正) (陈述|偏好|约束|待办) ([a-z][a-z0-9-]{0,31})(?: v([1-9][0-9]{0,15}))?[：:]([^\r\n]+)$/.exec(text.trim());
  if (!match) return;
  const [, action, label, slot, version, raw] = match;
  if (!label || !slot || !raw || (action === "更正") !== (version !== undefined)) return;
  const expectedVersion = version === undefined ? 0 : Number(version);
  const value = raw.trim();
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion === Number.MAX_SAFE_INTEGER || !validValue(value)) return;
  return { slot, kind: kinds[label as keyof typeof kinds], value, expectedVersion };
}

export async function queueNativeChatDerivation(client: PoolClient, grant: Grant, source: StoredSource, version: number) {
  if (!parseDeclaration(source.content?.text)) return;
  await client.query(`INSERT INTO native_chat_derivation_jobs
    (tenant_id,owner_id,source_id,source_version,grant_id,policy_epoch) VALUES ($1,$2,$3,$4,$5,$6)`,
  [...scopeValues(grant), source.source_id, version, grant.grant_id, grant.policy_epoch]);
}

export function isNativeDeclaration(source: StoredSource): boolean {
  return !!parseDeclaration(source.content?.text);
}

export type NativeJob = Scope & { source_id: string; source_version: string; grant_id: string; policy_epoch: string };
type Job = NativeJob;
type Source = Descriptor & { source_system_id: string; conversation_id: string; group_id: string;
  head_version: string; document: StoredSource };
type Slot = { memory_id: string; memory_kind: MemoryKind; entity_id: string; head_version: string; erased: boolean };
type Coordinates = Pick<Source, "source_system_id" | "conversation_id">;
export type JobOutcome = "applied" | "conflict" | "suppressed";
export type OutcomeObserver = (client: PoolClient, job: NativeJob, outcome: JobOutcome) => Promise<void>;

async function finish(client: PoolClient, job: Job, status: JobOutcome) {
  await client.query(`UPDATE native_chat_derivation_jobs SET status=$5
    WHERE (tenant_id,owner_id,source_id,source_version)=($1,$2,$3,$4)`,
  [...scopeValues(job), job.source_id, job.source_version, status]);
}

async function sourceForJob(client: PoolClient, job: Job) {
  return (await client.query<Source>(`SELECT s.entity_id,s.domains,s.group_id,s.head_version,o.source_system_id,o.conversation_id,r.document
    FROM native_chat_origins o JOIN sources s USING (tenant_id,owner_id,source_id)
    JOIN source_revisions r USING (tenant_id,owner_id,source_id)
    WHERE (o.tenant_id,o.owner_id,o.source_id,r.version)=($1,$2,$3,$4)
      AND s.kind='user_input' AND s.domains=ARRAY[$5]::text[]
      AND NOT EXISTS (SELECT 1 FROM lifecycle_erased_sources x
        WHERE (x.tenant_id,x.owner_id,x.source_id)=(o.tenant_id,o.owner_id,o.source_id))`,
  [...scopeValues(job), job.source_id, job.source_version, NATIVE_CHAT_DOMAIN])).rows[0];
}

async function findSlot(client: PoolClient, scope: Scope, coords: Coordinates, slot: string) {
  return (await client.query<Slot>(`SELECT n.memory_id,n.memory_kind,m.entity_id,m.head_version,m.erased
    FROM native_chat_memory_slots n JOIN memories m USING (tenant_id,owner_id,memory_id)
    WHERE (n.tenant_id,n.owner_id,n.source_system_id,n.conversation_id,n.slot)=($1,$2,$3,$4,$5)`,
  [...scopeValues(scope), coords.source_system_id, coords.conversation_id, slot])).rows[0];
}

const ref = (memoryId: string, version: number) => ({ kind: "memory" as const, id: memoryId, version });

async function writeProjection(client: PoolClient, job: Job, grant: Grant, source: Source, declaration: Declaration): Promise<JobOutcome> {
  const { slot, kind, value, expectedVersion } = declaration;
  const memory = await findSlot(client, job, source, slot);
  if (memory?.erased) return "suppressed";
  if (Number(memory?.head_version ?? 0) !== expectedVersion
    || (memory && (memory.memory_kind !== kind || memory.entity_id !== source.entity_id))) return "conflict";

  const version = expectedVersion + 1;
  const scope = scopeValues(job);
  const memoryId = memory?.memory_id ?? `native-memory-${fingerprint([...scope, source.source_system_id, source.conversation_id, slot])}`;
  if (memory) {
    await client.query(`UPDATE memories SET head_version=$4 WHERE (tenant_id,owner_id,memory_id)=($1,$2,$3)`, [...scope, memoryId, version]);
    // The old reference keeps its provenance for audit, while its projected value stops being usable.
    await client.query(`UPDATE memory_revisions SET document='{}'::jsonb
      WHERE (tenant_id,owner_id,memory_id,version)=($1,$2,$3,$4)`, [...scope, memoryId, expectedVersion]);
  } else {
    // Reserve a separate namespace from native source groups and the existing hydration slots.
    const created = await client.query(`INSERT INTO memories (tenant_id,owner_id,memory_id,entity_id,source_group_id,head_version)
      VALUES ($1,$2,$3,$4,$3,1) ON CONFLICT DO NOTHING`, [...scope, memoryId, source.entity_id]);
    if (!created.rowCount) return "conflict";
    await client.query(`INSERT INTO native_chat_memory_slots
      (tenant_id,owner_id,source_system_id,conversation_id,slot,memory_id,memory_kind) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [...scope, source.source_system_id, source.conversation_id, slot, memoryId, kind]);
  }
  const receipt: Receipt = {
    operation_id: randomUUID(), status: "applied", memory_id: memoryId, memory_version: version,
    business_record_status: "not_asserted", authority_kind: "user_reported", projection_status: "supported",
    ...(memory ? { invalidated_memory_versions: [expectedVersion] } : {}),
  };
  await insertOperation(client, grant, source, receipt);
  await client.query(`INSERT INTO memory_revisions
    (tenant_id,owner_id,memory_id,version,source_id,source_version,operation_id,document)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
  [...scope, memoryId, version, job.source_id, job.source_version, receipt.operation_id,
    { structured: { schema_id: "conversation.native-declaration", schema_version: 1, data: { value } } }]);
  return "applied";
}

export async function applyNextNativeChatDerivation(database: Pool, fault?: Fault, observe?: OutcomeObserver,
  target?: Scope & { source_id: string }) {
  const worked = await transaction(database, async client => {
    const job = (await client.query<Job>(`SELECT tenant_id,owner_id,source_id,source_version,grant_id,policy_epoch
      FROM native_chat_derivation_jobs WHERE status='pending'
        AND ($1::text IS NULL OR (tenant_id,owner_id,source_id)=($1,$2,$3)) ORDER BY job_sequence LIMIT 1`,
    target ? [...scopeValues(target), target.source_id] : [null, null, null])).rows[0];
    if (!job) return false;

    // Follow the same owner-before-job lock order as native lifecycle control.
    await lockOwner(client, job);
    const stillPending = (await client.query(`SELECT 1 FROM native_chat_derivation_jobs
      WHERE (tenant_id,owner_id,source_id,source_version)=($1,$2,$3,$4) AND status='pending' FOR UPDATE`,
    [...scopeValues(job), job.source_id, job.source_version])).rowCount;
    if (!stillPending) return false;

    const source = await sourceForJob(client, job);
    const declaration = parseDeclaration(source?.document.content?.text);
    let outcome: JobOutcome = "suppressed";
    if (source && source.head_version === job.source_version && source.document.lifecycle === "active"
      && source.document.authority_kind === "user_reported" && declaration
      && !(await nativeChatSuppressed(client, job, source))) {
      let grant: Grant | undefined;
      try {
        const candidate = await authorizeStored(client, job, job.grant_id, job.policy_epoch);
        assertGrant(candidate, Number(job.policy_epoch), declaration.expectedVersion ? "memory.revise" : "memory.write");
        await requireNativeChatRegistration(client, candidate, job, source.source_system_id, source.entity_id);
        grant = candidate;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
      }
      if (grant) outcome = await writeProjection(client, job, grant, source, declaration);
    }
    await finish(client, job, outcome);
    fault?.("beforeNativeDerivationCommit");
    await observe?.(client, job, outcome);
    return true;
  });
  if (worked) fault?.("afterNativeDerivationCommit");
}

export function readNativeChatEvidence(database: Pool, auth: Credential, payload: unknown, scope: Scope) {
  const input = decode(evidence, payload);
  return transaction(database, async client => {
    const grant = await authorize(client, auth, "evidence.read", true);
    // The preview read credential is independent from both source admission and destructive control.
    if (grant.actions.includes("source.write") || grant.actions.includes("memory.write") || grant.actions.includes("memory.revise")) {
      throw new ApiError(403, "ACTION_NOT_ALLOWED", "An independent native evidence credential is required.");
    }
    await requireNativeChatRegistration(client, grant, scope, input.source_system_id);
    await lockOwner(client, grant);
    if (await nativeChatSuppressed(client, grant, input)) throw missing();
    const slot = await findSlot(client, grant, input, input.slot);
    if (!slot || slot.erased) throw missing();
    checkScope(grant, { entity_id: slot.entity_id, domains: nativeDomains });
    await requireNativeChatRegistration(client, grant, scope, input.source_system_id, slot.entity_id);
    const head = Number(slot.head_version);
    const row = (await client.query<{ source_id: string; source_version: string; document: unknown }>(`
      SELECT r.source_id,r.source_version,r.document FROM memory_revisions r
      JOIN sources s USING (tenant_id,owner_id,source_id)
      JOIN native_chat_origins o USING (tenant_id,owner_id,source_id)
      JOIN source_revisions v ON (v.tenant_id,v.owner_id,v.source_id,v.version)=(r.tenant_id,r.owner_id,r.source_id,r.source_version)
      WHERE (r.tenant_id,r.owner_id,r.memory_id,r.version)=($1,$2,$3,$4)
        AND (o.source_system_id,o.conversation_id,s.entity_id)=($5,$6,$7)
        AND s.kind='user_input' AND s.domains=ARRAY[$8]::text[]
        AND s.head_version=r.source_version AND v.document->>'lifecycle'='active'
        AND NOT EXISTS (SELECT 1 FROM lifecycle_erased_sources x
          WHERE (x.tenant_id,x.owner_id,x.source_id)=(s.tenant_id,s.owner_id,s.source_id))`,
    [...scopeValues(grant), slot.memory_id, head, input.source_system_id, input.conversation_id, slot.entity_id, NATIVE_CHAT_DOMAIN])).rows[0];
    if (!row) throw missing();
    if (head !== input.version) {
      throw new ApiError(409, "STALE_REFERENCE", "That native declaration version is no longer current.", false, {
        current_ref: ref(slot.memory_id, head),
      });
    }
    const content = projection.safeParse(row.document);
    if (!content.success) throw missing();
    return { slot: input.slot, ref: ref(slot.memory_id, head), memory_kind: slot.memory_kind, content: content.data,
      source_refs: [{ kind: "source" as const, id: row.source_id, version: Number(row.source_version) }] };
  });
}
