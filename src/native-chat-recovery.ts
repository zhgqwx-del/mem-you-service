import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { authorize, scopeValues, type Credential, type Scope } from "./auth.ts";
import { transaction } from "./db.ts";
import { DurableJournal } from "./lifecycle-journal.ts";
import { applyNextNativeChatDerivation, type JobOutcome, type NativeJob } from "./native-chat-derivations.ts";
import { nativeChatSuppressed, requireNativeChatRegistration } from "./native-chat-lifecycle.ts";
import { ApiError, decode, fingerprint, id, type SourceDocument } from "./protocol.ts";
import { writeSync, type Fault, type NativeSourceRecorder } from "./sources.ts";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const source = z.object({
  kind: z.literal("source"), tenant_id: id, owner_id: id, source_system_id: id, conversation_id: id, item_id: id,
  source_id: id, request_hash: digest, request_key: id, operation_id: id, grant_id: id,
  policy_epoch: z.number().int().safe().nonnegative(),
}).strict();
const terminal = z.object({
  kind: z.literal("outcome"), tenant_id: id, owner_id: id, source_id: id,
  status: z.enum(["applied", "conflict", "suppressed"]),
  memory_ref: z.object({ memory_id: id, version: z.number().int().safe().positive() }).strict().optional(),
}).strict().refine(value => (value.status === "applied") === (value.memory_ref !== undefined));
const binding = z.object({ kind: z.literal("binding"), control_journal_id: id }).strict();
const entry = z.union([binding, source, terminal]);
type Entry = z.infer<typeof entry>;
export type NativeSourceEntry = z.infer<typeof source>;
type Outcome = z.infer<typeof terminal>;
type Sql = Pool | PoolClient;
type SourceIdentity = Scope & { source_id: string };
type LiveSource = {
  source_system_id: string; conversation_id: string; item_id: string; request_hash: string; operation_id: string;
  grant_id: string; policy_epoch: string; status: "pending" | JobOutcome;
};
const nextQuery = z.object({ source_system_id: id }).strict();
const keyOf = (value: SourceIdentity) => JSON.stringify([...scopeValues(value), value.source_id]);
export const nativeRecoveryUnavailable = () => new ApiError(503, "NATIVE_RECOVERY_UNAVAILABLE", "Native chat recovery could not be verified.", true);
const unavailable = nativeRecoveryUnavailable;
const mismatch = () => new ApiError(409, "RECOVERY_INPUT_MISMATCH", "The input does not match the next recovery entry.");
const fieldsMatch = (expected: NativeSourceEntry, actual: Omit<NativeSourceEntry, "operation_id">) => {
  const { operation_id: _operationId, ...entry } = expected;
  return fingerprint(entry) === fingerprint(actual);
};

function projectJournal(entries: readonly Entry[]) {
  const sources = new Map<string, NativeSourceEntry>();
  const outcomes = new Map<string, Outcome>();
  const root = entries[0];
  if (root?.kind !== "binding") throw unavailable();
  for (const row of entries.slice(1)) {
    if (row.kind === "binding") throw unavailable();
    const key = keyOf(row);
    if (row.kind === "source") {
      if (sources.has(key)) throw unavailable();
      sources.set(key, row);
    } else {
      if (!sources.has(key) || outcomes.has(key)) throw unavailable();
      outcomes.set(key, row);
    }
  }
  return { root, sources, outcomes };
}

export async function nativeRecoveryCheckpoint(directory: string): Promise<string> {
  const journal = await DurableJournal.load(directory, undefined, entry.parse, false);
  const entries = await journal.entries();
  projectJournal(entries);
  return fingerprint({ identity: journal.identity, entries });
}

async function readSource(client: Sql, original: NativeSourceEntry) {
  const rows = (await client.query<LiveSource>(`SELECT o.source_system_id,o.conversation_id,o.item_id,r.request_hash,r.operation_id,
    j.grant_id,j.policy_epoch,j.status FROM native_chat_origins o
    JOIN source_revisions r USING(tenant_id,owner_id,source_id)
    JOIN native_chat_derivation_jobs j ON (j.tenant_id,j.owner_id,j.source_id,j.source_version)=(r.tenant_id,r.owner_id,r.source_id,r.version)
    WHERE (o.tenant_id,o.owner_id,o.source_id,r.version)=($1,$2,$3,1)`, [...scopeValues(original), original.source_id])).rows;
  const current = rows[0];
  if (current && (current.source_system_id !== original.source_system_id || current.conversation_id !== original.conversation_id
    || current.item_id !== original.item_id || current.request_hash !== original.request_hash || current.operation_id !== original.operation_id
    || current.grant_id !== original.grant_id || Number(current.policy_epoch) !== original.policy_epoch)) throw unavailable();
  return current;
}

async function readOutcome(client: Sql, scope: SourceIdentity, status: JobOutcome): Promise<Outcome> {
  let memory_ref: Outcome["memory_ref"];
  if (status === "applied") {
    const rows = (await client.query<{ memory_id: string; version: string }>(`SELECT memory_id,version FROM memory_revisions
      WHERE (tenant_id,owner_id,source_id,source_version)=($1,$2,$3,1)`, [...scopeValues(scope), scope.source_id])).rows;
    if (rows.length !== 1) throw unavailable();
    memory_ref = { memory_id: rows[0]!.memory_id, version: Number(rows[0]!.version) };
  }
  return { kind: "outcome", tenant_id: scope.tenant_id, owner_id: scope.owner_id, source_id: scope.source_id,
    status, ...(memory_ref ? { memory_ref } : {}) };
}

export class NativeChatRecovery implements NativeSourceRecorder {
  private ready = false;
  private recoveryInputs: ReadonlySet<string> | undefined;
  private readonly database: Pool;
  private readonly journal: DurableJournal<Entry>;
  private readonly controlIdentity: string;
  private readonly pinnedCheckpoint: string | undefined;

  private constructor(database: Pool, journal: DurableJournal<Entry>, controlIdentity: string, pinnedCheckpoint?: string) {
    this.database = database;
    this.journal = journal;
    this.controlIdentity = controlIdentity;
    this.pinnedCheckpoint = pinnedCheckpoint;
  }

  static async open(database: Pool, directory: string | undefined, controlIdentity: string | undefined,
    enabled: boolean, recovering: boolean, checkpoint: string | undefined) {
    const storage = (await database.query<{ native_recovery_journal_id: string | null }>(
      "SELECT native_recovery_journal_id FROM lifecycle_storage WHERE active")).rows[0];
    const bound = storage?.native_recovery_journal_id ?? undefined;
    if (!directory && !bound && !(enabled && recovering) && checkpoint === undefined) return undefined;
    if (!enabled || !directory || !controlIdentity || !storage || (recovering && (!bound || !digest.safeParse(checkpoint).success))
      || (!recovering && checkpoint !== undefined)) throw unavailable();
    const log = await DurableJournal.load(directory, bound, entry.parse);
    if (log.identity === controlIdentity) throw unavailable();
    const entries = await log.entries();
    if (!bound) {
      // Previously projected rows cannot be backdated into an independent recovery history.
      if ((await database.query("SELECT 1 FROM native_chat_derivation_jobs LIMIT 1")).rowCount || entries.length > 1) throw unavailable();
      if (entries.length === 0) await log.append({ kind: "binding", control_journal_id: controlIdentity });
      else if (entries[0]?.kind !== "binding" || entries[0].control_journal_id !== controlIdentity) throw unavailable();
      await database.query("UPDATE lifecycle_storage SET native_recovery_journal_id=$1 WHERE active", [log.identity]);
    }
    const service = new NativeChatRecovery(database, log, controlIdentity, checkpoint);
    const missing = await service.advance();
    if (missing && !recovering) throw unavailable();
    return service;
  }

  get catchingUp() { return !this.ready; }

  checkCheckpoint(header: string | string[] | undefined) {
    if (!this.pinnedCheckpoint || header !== this.pinnedCheckpoint) throw unavailable();
  }

  private async snapshot() {
    const entries = await this.journal.entries();
    const proof = projectJournal(entries);
    if (proof.root.control_journal_id !== this.controlIdentity) throw unavailable();
    if (!this.ready && this.pinnedCheckpoint) {
      // Only terminal outcomes for already pinned inputs may extend a recovery pin.
      let count = entries.length;
      while (fingerprint({ identity: this.journal.identity, entries: entries.slice(0, count) }) !== this.pinnedCheckpoint) {
        if (entries[--count]?.kind !== "outcome") throw unavailable();
      }
      this.recoveryInputs = new Set(projectJournal(entries.slice(0, count)).sources.keys());
    }
    return proof;
  }

  async operationId(client: PoolClient, input: Omit<NativeSourceEntry, "operation_id">): Promise<string | undefined> {
    const { sources } = await this.snapshot();
    const existing = sources.get(keyOf(input));
    if (existing && !fieldsMatch(existing, input)) throw mismatch();
    // An intent synced before a failed SQL commit is durable. Only the same input
    // may fill its position; no other acceptance can overtake it.
    for (const source of sources.values()) {
      if (await nativeChatSuppressed(client, source, source) || await readSource(client, source)) continue;
      if (source !== existing) throw unavailable();
      break;
    }
    return existing?.operation_id;
  }

  async record(input: NativeSourceEntry) {
    const { sources } = await this.snapshot();
    const existing = sources.get(keyOf(input));
    if (existing) {
      if (fingerprint(existing) !== fingerprint(input)) throw mismatch();
      return;
    }
    if (!this.ready) throw mismatch();
    await this.journal.append(input);
  }

  async recordOutcome(client: PoolClient, job: NativeJob, status: JobOutcome) {
    const existing = await this.verifyOutcome(client, job, status);
    if (!existing) await this.journal.append(await readOutcome(client, job, status));
  }

  private async verifyOutcome(client: Sql, source: SourceIdentity, status: JobOutcome) {
    const { sources, outcomes } = await this.snapshot();
    const key = keyOf(source);
    if (!sources.has(key)) throw unavailable();
    const expected = outcomes.get(key);
    if (expected && fingerprint(expected) !== fingerprint(await readOutcome(client, source, status))) throw unavailable();
    return expected;
  }

  private async advance(fault?: Fault): Promise<NativeSourceEntry | undefined> {
    const { sources } = await this.snapshot();
    const jobs = (await this.database.query<SourceIdentity>("SELECT tenant_id,owner_id,source_id FROM native_chat_derivation_jobs")).rows;
    if (jobs.some(job => !sources.has(keyOf(job)))) throw unavailable();
    const heads = new Map<string, { version: number; sourceId: string }>();
    for (const record of sources.values()) {
      const protectedScope = await transaction(this.database, client => nativeChatSuppressed(client, record, record), true);
      if (protectedScope) continue; // Independent session delete/revoke supersedes the old content.
      let current = await readSource(this.database, record);
      if (!current) return record;
      if (current.status === "pending") {
        await applyNextNativeChatDerivation(this.database, fault,
          (client, job, status) => this.recordOutcome(client, job, status), record);
        current = await readSource(this.database, record);
      }
      if (!current || current.status === "pending") throw unavailable();
      const expected = await this.verifyOutcome(this.database, record, current.status);
      const actual = expected ?? await readOutcome(this.database, record, current.status);
      if (!expected) await this.journal.append(actual);
      if (actual.memory_ref) {
        const key = JSON.stringify([...scopeValues(record), actual.memory_ref.memory_id]);
        const current = heads.get(key);
        if (current && current.version >= actual.memory_ref.version) throw unavailable();
        heads.set(key, { version: actual.memory_ref.version, sourceId: record.source_id });
      }
    }
    // No old revision or erased projection may retain a usable document after recovery.
    const stale = await this.database.query(`SELECT 1 FROM native_chat_memory_slots s
      JOIN memories m USING(tenant_id,owner_id,memory_id)
      JOIN memory_revisions r USING(tenant_id,owner_id,memory_id)
      WHERE (m.erased OR r.version<>m.head_version) AND r.document<>'{}'::jsonb LIMIT 1`);
    if (stale.rowCount) throw unavailable();
    const live = (await this.database.query<Scope & { memory_id: string; version: string; source_id: string | null; has_content: boolean | null }>(`
      SELECT s.tenant_id,s.owner_id,s.memory_id,m.head_version AS version,r.source_id,
        r.document<>'{}'::jsonb AS has_content FROM native_chat_memory_slots s
      JOIN memories m USING(tenant_id,owner_id,memory_id)
      LEFT JOIN memory_revisions r ON (r.tenant_id,r.owner_id,r.memory_id,r.version)=(m.tenant_id,m.owner_id,m.memory_id,m.head_version)
      WHERE NOT m.erased`)).rows;
    if (live.length !== heads.size || live.some(row => {
      const expected = heads.get(JSON.stringify([...scopeValues(row), row.memory_id]));
      return !expected || Number(row.version) !== expected.version || row.source_id !== expected.sourceId || !row.has_content;
    })) throw unavailable();
    this.ready = true;
  }

  async nextFor(auth: Credential, scope: Scope, payload: unknown) {
    const { source_system_id } = decode(nextQuery, payload);
    const grant = await transaction(this.database, async client => {
      const grant = await authorize(client, auth, "source.write", true);
      await requireNativeChatRegistration(client, grant, scope, source_system_id);
      return grant;
    });
    if (this.ready) return { status: "done" as const };
    const next = await this.advance();
    if (!next) return { status: "done" as const };
    if (next.tenant_id !== scope.tenant_id || next.owner_id !== scope.owner_id || next.source_system_id !== source_system_id
      || next.grant_id !== grant.grant_id || next.policy_epoch !== Number(grant.policy_epoch)) {
      return { status: "waiting" as const };
    }
    return { status: "replay" as const, source_id: next.source_id, conversation_id: next.conversation_id, item_id: next.item_id };
  }

  async replay(auth: Credential, scope: Scope, input: SourceDocument, requestKey: string, fault?: Fault) {
    if (!input.origin_ref || !input.about_entity_id) throw mismatch();
    const origin = input.origin_ref;
    const entity = input.about_entity_id;
    const grant = await transaction(this.database, async client => {
      const grant = await authorize(client, auth, "source.write", true);
      await requireNativeChatRegistration(client, grant, scope, origin.source_system_id, entity);
      return grant;
    });
    const { sources } = await this.snapshot();
    const prior = sources.get(keyOf({ ...scope, source_id: input.source_id }));
    if (!prior || !this.recoveryInputs?.has(keyOf(prior)) || prior.grant_id !== grant.grant_id || prior.policy_epoch !== Number(grant.policy_epoch)
      || prior.request_key !== requestKey || prior.request_hash !== fingerprint(input)) throw mismatch();
    // A lost response may be retried for a previously restored source with its original key.
    const next = this.ready ? undefined : await this.advance(fault);
    if ((!next || keyOf(prior) !== keyOf(next)) && !await readSource(this.database, prior)) throw mismatch();
    const receipt = await writeSync(this.database, auth, requestKey, input, fault, scope, true, this);
    if (!this.ready) await this.advance(fault);
    return receipt;
  }
}
