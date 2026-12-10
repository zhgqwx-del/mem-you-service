import type { Pool } from "pg";
import { z } from "zod";
import { transaction } from "../../../src/db.ts";
import { parseHydrationCalendarDate } from "../../../src/hydration-time-query.ts";
import { createVerifier, currentScope, type Scope } from "./auth.ts";
import { feedbackAgent, historyQuerySchema, outcomeSchema, serviceOrigin,
  type AgentConfig, type HistoryQuery, type Transport } from "./feedback-agent.ts";
import { historyAnswerContext } from "./history-answer.ts";
import { fingerprint, invalid, keySchema, notFound, parseKey, parseOperation, RecordError, type RecordInput } from "./protocol.ts";

const operationPath = "/v1/record-operations";
const receiptSchema = z.object({
  status: z.literal("committed"), operation_id: keySchema, action_id: keySchema, record_id: keySchema,
  record_version: z.number().int().positive(),
});
const recordSchema = z.object({
  record_id: keySchema, record_version: z.number().int().positive(), amount: z.string(), unit: z.literal("ml"),
  beverage_kind: z.literal("water"), occurred_at: z.string(), timezone: z.string(),
});
const sourceReference = z.object({ sourceId: keySchema, sourceGroupId: keySchema });
const storedOutcome = z.union([outcomeSchema, z.object({ status: z.literal("history_reference"), itemId: keySchema })]);
type Receipt = z.infer<typeof receiptSchema>;
type Drink = z.infer<typeof recordSchema>;
type Outcome = z.infer<typeof outcomeSchema>;
type StoredOutcome = z.infer<typeof storedOutcome>;
type Phase = "ready" | "creating_session" | "session_ready" | "posting_turn" | "turn_known" | "finished";
type Submission = { input: RecordInput; requested: boolean; historyQuery?: string };
type Binding = {
  subject_id: string;
  requested: boolean;
  request_hash: string;
  history_query_hash: string | null;
  operation_id: string | null;
  phase: Phase;
  session_id: string | null;
  turn_id: string | null;
  outcome: StoredOutcome | null;
};
type Feedback =
  | { status: "skipped" }
  | { status: "pending"; sessionId: string | null; turnId: string | null }
  | (Outcome & { sessionId: string; turnId: string });

const conflict = () => new RecordError(409, "IDEMPOTENCY_CONFLICT", "Operation key is already in use.");
const unavailable = () => new RecordError(503, "SERVICE_UNAVAILABLE", "Record service is unavailable.");
const selectors = "tenant_id=$1 AND owner_id=$2 AND client_operation_id=$3";

export function createRecordFeedback(options: {
  database: Pool;
  recordOrigin: string;
  recordAuth: unknown;
  agent: AgentConfig;
  transport?: Transport;
}) {
  const origin = serviceOrigin(options.recordOrigin);
  const transport = options.transport ?? (request => fetch(request));
  const { database } = options;
  const verify = createVerifier(options.recordAuth);
  const agent = feedbackAgent(options.agent, transport);

  async function recordRequest<T>(authorization: string, path: string, schema: z.ZodType<T>,
    submit?: { key: string; input: RecordInput }): Promise<T | undefined> {
    const headers = new Headers({ authorization });
    if (submit) {
      headers.set("idempotency-key", submit.key);
      headers.set("content-type", "application/json");
    }
    const response = await transport(new Request(origin + path, {
      method: submit ? "POST" : "GET", headers, body: submit && JSON.stringify(submit.input),
      redirect: "error", signal: AbortSignal.timeout(4_000),
    })).catch(() => { throw unavailable(); });
    if (response.status === 200 || (submit && response.status === 201)) {
      const parsed = schema.safeParse(await response.json().catch(() => undefined));
      if (parsed.success) return parsed.data;
      throw unavailable();
    }
    await response.body?.cancel();
    if (response.status === 404 && !submit) return undefined;
    if (response.status === 409 && submit) throw conflict();
    throw unavailable();
  }

  const lookupReceipt = (authorization: string, key: string) =>
    recordRequest(authorization, operationPath + "?client_operation_id=" + encodeURIComponent(key), receiptSchema);

  async function save(authorization: string, key: string, input: RecordInput) {
    try {
      const receipt = await recordRequest(authorization, operationPath, receiptSchema, { key, input });
      if (receipt) return receipt;
    } catch (error) {
      if (!(error instanceof RecordError) || error.status !== 503) throw error;
      const receipt = await lookupReceipt(authorization, key);
      if (receipt) return receipt;
    }
    throw unavailable();
  }

  async function advance(values: readonly string[], from: Phase, to: Phase,
    result: { sessionId?: string; turnId?: string; outcome?: StoredOutcome } = {}) {
    return (await database.query<Binding>(`UPDATE record_feedback SET phase=$5,
      session_id=COALESCE($6,session_id), turn_id=COALESCE($7,turn_id), outcome=COALESCE($8,outcome)
      WHERE ${selectors} AND phase=$4 RETURNING *`,
    [...values, from, to, result.sessionId ?? null, result.turnId ?? null, result.outcome ?? null])).rows[0];
  }

  async function currentSource(scope: Scope, receipt: Receipt) {
    const { rows } = await database.query(`SELECT document->>'source_id' AS "sourceId", document->>'source_group_id' AS "sourceGroupId"
      FROM record_outbox WHERE record_id=$1 AND tenant_id=$2 AND owner_id=$3
        AND document->>'about_entity_id'=$4 AND document->>'source_kind'='external_record'
        AND document->'external_record_ref'->>'record_id'=$1
        AND document->'external_record_ref'->>'external_version'=$5`,
    [receipt.record_id, scope.tenant_id, scope.owner_id, scope.self_subject_id, String(receipt.record_version)]);
    if (rows.length === 1) {
      const source = sourceReference.safeParse(rows[0]);
      if (source.success) return source.data;
    }
  }

  async function progress(scope: Scope, values: readonly string[], row: Binding,
    receipt: Receipt, record: Drink, submission?: Submission): Promise<Feedback> {
    if (!row.requested) return { status: "skipped" };
    const pending = () => ({ status: "pending" as const, sessionId: row.session_id, turnId: row.turn_id });
    if (scope.tenant_id !== options.agent.tenantId) return pending();
    const feedbackKey = "diandi-feedback-" + fingerprint([scope.tenant_id, scope.owner_id, receipt.operation_id]);

    if (row.phase === "ready" && submission) {
      const claim = await advance(values, "ready", "creating_session");
      if (!claim) return pending();
      const sessionId = await agent.create(scope);
      if (!sessionId) return pending();
      row = (await advance(values, "creating_session", "session_ready", { sessionId })) ?? claim;
    }

    const sessionId = row.session_id;
    if (!sessionId) return pending();
    if (row.phase === "session_ready" && submission) {
      const source = options.agent.historySigningKey ? await currentSource(scope, receipt).catch(() => undefined) : undefined;
      if (options.agent.historySigningKey && !source) return pending();
      const claim = await advance(values, "session_ready", "posting_turn");
      if (!claim) return pending();
      row = claim;
      const { record_id, record_version, ...facts } = record;
      const text = submission.historyQuery;
      const historicalAnswer = historyAnswerContext(text);
      const query: HistoryQuery | undefined = text === undefined ? undefined : {
        text, timeBasis: parseHydrationCalendarDate(text) ? "occurred" : "recorded_at",
        ...(historicalAnswer ? { answerFields: historicalAnswer.history_answer_fields } : {}),
      };
      const saved = { status: receipt.status, record_version };
      const modelInput = historicalAnswer
        ? { intent: "requested", receipt: saved, ...historicalAnswer }
        : { intent: "requested", record: facts, receipt: saved };
      const turnId = await agent.submit(scope, sessionId, feedbackKey, modelInput, source, query);
      if (turnId) row = (await advance(values, "posting_turn", "turn_known", { turnId })) ?? row;
    }

    if (row.phase === "posting_turn") {
      const turnId = await agent.find(scope, sessionId, feedbackKey);
      if (turnId) row = (await advance(values, "posting_turn", "turn_known", { turnId })) ?? row;
    }

    const turnId = row.turn_id;
    if (!turnId) return pending();
    if (row.outcome?.status === "history_reference") {
      const observed = await agent.observe(scope, sessionId, turnId, feedbackKey);
      if (!observed?.history) return pending();
      const { outcome } = observed;
      if (outcome.status === "completed" && outcome.itemId !== row.outcome.itemId) return pending();
      return { ...outcome, sessionId, turnId };
    }
    if (row.phase === "turn_known") {
      const observed = await agent.observe(scope, sessionId, turnId, feedbackKey);
      if (!observed) return pending();
      const { outcome } = observed;
      const stored: StoredOutcome = observed.history && outcome.status === "completed"
        ? { status: "history_reference", itemId: outcome.itemId } : outcome;
      const finished = await advance(values, "turn_known", "finished", { outcome: stored });
      if (!finished) return pending();
      return { ...outcome, sessionId, turnId };
    }
    return row.outcome ? { ...outcomeSchema.parse(row.outcome), sessionId, turnId } : pending();
  }

  async function execute(authorization: string, key: string, submission?: Submission) {
    const identity = await verify(authorization);
    const { scope, values, row } = await transaction(database, async client => {
      const scope = await currentScope(client, identity);
      const values = [scope.tenant_id, scope.owner_id, key];
      const hash = submission && fingerprint(submission.input);
      const queryHash = submission?.historyQuery === undefined ? null : fingerprint(submission.historyQuery);
      if (submission) {
        await client.query(`INSERT INTO record_feedback
          (tenant_id,owner_id,client_operation_id,subject_id,request_hash,requested,history_query_hash) VALUES ($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT (tenant_id,owner_id,client_operation_id) DO NOTHING`,
        [...values, scope.self_subject_id, hash, submission.requested, queryHash]);
      }
      const row = (await client.query<Binding>(`SELECT * FROM record_feedback WHERE ${selectors}`, values)).rows[0];
      if (!row || row.subject_id !== scope.self_subject_id) throw notFound();
      if (submission && (row.request_hash !== hash || row.requested !== submission.requested || row.history_query_hash !== queryHash)) {
        throw conflict();
      }
      return { scope, values, row };
    });

    const receipt = !row.operation_id && submission
      ? await save(authorization, key, submission.input)
      : await lookupReceipt(authorization, key);
    if (!receipt) throw notFound();
    const record = await recordRequest(authorization, "/v1/records/" + receipt.record_id, recordSchema);
    if (!record || record.record_id !== receipt.record_id || record.record_version !== receipt.record_version) throw unavailable();

    const binding = (await database.query<Binding>(`UPDATE record_feedback AS feedback SET operation_id=$5
      WHERE ${selectors} AND subject_id=$4 AND (operation_id IS NULL OR operation_id=$5)
        AND EXISTS (SELECT 1 FROM record_operations AS operation
          WHERE operation.operation_id=$5 AND operation.tenant_id=$1 AND operation.owner_id=$2
            AND operation.client_operation_id=$3 AND operation.subject_id=$4
            AND operation.request_hash=feedback.request_hash)
      RETURNING *`,
    [...values, scope.self_subject_id, receipt.operation_id])).rows[0];
    if (!binding) throw unavailable();
    const feedback = await progress(scope, values, binding, receipt, record, submission);
    return { receipt, record, feedback };
  }

  return {
    submit(authorization: string, clientOperationId: string, input: unknown, requested = false, historyQuery?: string) {
      const parsed = parseOperation(input);
      if (parsed.kind !== "confirmed_drink" || typeof requested !== "boolean") throw invalid();
      if (historyQuery !== undefined && (!requested || !options.agent.historySigningKey || !historyQuerySchema.safeParse(historyQuery).success)) {
        throw invalid();
      }
      return execute(authorization, parseKey(clientOperationId), { input: parsed, requested, historyQuery });
    },
    read(authorization: string, clientOperationId: string) {
      return execute(authorization, parseKey(clientOperationId));
    },
  };
}
