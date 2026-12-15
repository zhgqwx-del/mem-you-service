import { createHmac } from "node:crypto";
import { z } from "zod";
import type { Scope } from "./auth.ts";
import type { HistoryAnswerField } from "./history-answer.ts";
import { keySchema } from "./protocol.ts";

export type Transport = (request: Request) => Promise<Response>;
export type AgentConfig = { origin: string; tenantId: string; apiKey: string; id: string; version: number; historySigningKey?: string };
export type SourceReference = { sourceId: string; sourceGroupId: string };
export type WeightReview = { sourceVersion: number };
export type HistoryQuery = {
  text: string;
  timeBasis: "recorded_at" | "occurred";
  answerFields?: readonly HistoryAnswerField[];
};
export const historyQuerySchema = z.string().refine(value => value.trim().length > 0 && Buffer.byteLength(value, "utf8") <= 4_096);

export const outcomeSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("failed") }),
  z.object({ status: z.literal("completed"), itemId: keySchema, text: z.string().min(1) }),
]);
type Observation = { outcome: z.infer<typeof outcomeSchema>; history: boolean };

const session = z.object({ id: keySchema, tenantId: keySchema, userId: keySchema });
const turn = z.object({
  id: keySchema, sessionId: keySchema, status: z.enum(["inProgress", "completed", "interrupted", "failed"]),
  stopReason: z.string().optional(), metadata: z.object({ diandiFeedbackKey: z.string(), diandiHistory: z.unknown().optional() }).optional(),
});
const turns = z.object({ data: z.array(turn), nextCursor: z.string().nullable() });
const items = z.object({
  data: z.array(z.object({
    id: keySchema, sessionId: keySchema, turnId: keySchema, type: z.string(),
    status: z.string().optional(), phase: z.string().optional(), text: z.string().optional(),
  })),
});
const itemLimit = 200;
const loopbackHosts = ["127.0.0.1", "localhost", "[::1]"];
export const historySigningKeySchema = z.string().regex(/^[a-f0-9]{64}$/);

export function serviceOrigin(value: string) {
  const url = new URL(value);
  const local = loopbackHosts.includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/"
    || (url.protocol !== "https:" && !(local && url.protocol === "http:"))) {
    throw new Error("Expected a protected service origin");
  }
  return url.origin;
}

export function feedbackAgent(config: AgentConfig, transport: Transport) {
  const origin = serviceOrigin(config.origin);
  const signingKey = config.historySigningKey === undefined ? undefined
    : Buffer.from(historySigningKeySchema.parse(config.historySigningKey), "hex");
  if (signingKey && !loopbackHosts.includes(new URL(origin).hostname)) {
    throw new Error("Hydration history requires a local Agent origin");
  }
  const { tenantId, apiKey, id, version } = config;
  const matches = (value: z.infer<typeof turn>, sessionId: string, key: string) =>
    value.sessionId === sessionId && value.metadata?.diandiFeedbackKey === key;
  async function request<T>(scope: Scope, path: string, schema: z.ZodType<T>, expected: number, body?: object, key?: string) {
    if (scope.tenant_id !== tenantId) return;
    const headers = new Headers({ authorization: "Bearer " + apiKey, "x-user-id": scope.owner_id });
    if (body) headers.set("content-type", "application/json");
    if (key) headers.set("idempotency-key", key);
    try {
      const response = await transport(new Request(origin + path, {
        method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body),
        redirect: "error", signal: AbortSignal.timeout(4_000),
      }));
      if (response.status !== expected) {
        await response.body?.cancel();
        return;
      }
      const value = schema.safeParse(await response.json());
      return value.success ? value.data : undefined;
    } catch {
      // Transport failure leaves the result unknown. The persisted claim controls recovery.
      return;
    }
  }

  return {
    async create(scope: Scope) {
      const value = await request(scope, "/v1/sessions", session, 201, { agentId: id, agentVersion: version });
      if (value?.tenantId === scope.tenant_id && value.userId === scope.owner_id) return value.id;
    },
    async submit(scope: Scope, sessionId: string, key: string, facts: object, source?: SourceReference,
      historyQuery?: HistoryQuery, weightReview?: WeightReview) {
      if (weightReview && (!signingKey || historyQuery || !Number.isSafeInteger(weightReview.sourceVersion) || weightReview.sourceVersion < 1)) {
        throw new Error("Invalid protected weight review descriptor");
      }
      const metadata: Record<string, unknown> = { diandiFeedbackKey: key };
      if (signingKey) {
        if (!source) throw new Error("Cannot authorize history without the current record source");
        const { sourceId, sourceGroupId } = source;
        const entityId = scope.self_subject_id;
        const queryFields = historyQuery
          ? [historyQuery.text, historyQuery.timeBasis, ...(historyQuery.answerFields ? [historyQuery.answerFields] : [])]
          : [];
        const reviewFields = weightReview ? [["health.weight", weightReview.sourceVersion]] : [];
        const signature = createHmac("sha256", signingKey)
          .update(JSON.stringify([tenantId, scope.owner_id, sessionId, key, entityId, sourceId, sourceGroupId, ...queryFields, ...reviewFields]), "utf8")
          .digest("hex");
        metadata.diandiHistory = { entityId, sourceId, sourceGroupId, signature,
          ...(historyQuery ? { historyQuery } : {}), ...(weightReview ? { weightReview } : {}) };
      }
      const response = await request(scope, `/v1/sessions/${sessionId}/turns`, z.object({ turn }), 202, {
        input: [{ type: "text", text: JSON.stringify(facts) }], metadata,
        busyPolicy: "reject", stream: false,
      }, key);
      if (response && matches(response.turn, sessionId, key)) return response.turn.id;
    },
    async find(scope: Scope, sessionId: string, key: string) {
      const page = await request(scope, `/v1/sessions/${sessionId}/turns?limit=2`, turns, 200);
      const [value] = page?.data ?? [];
      if (page?.nextCursor === null && page.data.length === 1 && value && matches(value, sessionId, key)) return value.id;
    },
    async observe(scope: Scope, sessionId: string, turnId: string, key: string): Promise<Observation | undefined> {
      const value = await request(scope, `/v1/sessions/${sessionId}/turns/${turnId}`, turn, 200);
      if (!value || value.id !== turnId || !matches(value, sessionId, key) || value.status === "inProgress") return;
      const history = value.metadata?.diandiHistory !== undefined;
      if (value.status !== "completed" || value.stopReason !== "end_turn") return { outcome: { status: "failed" }, history };
      const page = await request(scope, `/v1/sessions/${sessionId}/items?turnId=${turnId}&limit=${itemLimit}`, items, 200);
      if (!page || page.data.length >= itemLimit) return;
      const finalItems = page.data.filter(item => item.type === "agentMessage" && item.phase === "finalAnswer"
        && item.status === "completed" && item.sessionId === sessionId && item.turnId === turnId && item.text?.trim());
      const [item] = finalItems;
      if (finalItems.length === 1 && item?.text) return { outcome: { status: "completed", itemId: item.id, text: item.text }, history };
    },
  };
}
