import { z } from "zod";
import type { Scope } from "./auth.ts";
import { keySchema } from "./protocol.ts";

export type Transport = (request: Request) => Promise<Response>;
export type AgentConfig = { origin: string; tenantId: string; apiKey: string; id: string; version: number };

export const outcomeSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("failed") }),
  z.object({ status: z.literal("completed"), itemId: keySchema, text: z.string().min(1) }),
]);

const session = z.object({ id: keySchema, tenantId: keySchema, userId: keySchema });
const turn = z.object({
  id: keySchema, sessionId: keySchema, status: z.enum(["inProgress", "completed", "interrupted", "failed"]),
  stopReason: z.string().optional(), metadata: z.object({ diandiFeedbackKey: z.string() }).optional(),
});
const turns = z.object({ data: z.array(turn), nextCursor: z.string().nullable() });
const items = z.object({
  data: z.array(z.object({
    id: keySchema, sessionId: keySchema, turnId: keySchema, type: z.string(),
    status: z.string().optional(), phase: z.string().optional(), text: z.string().optional(),
  })),
});
const itemLimit = 200;

export function serviceOrigin(value: string) {
  const url = new URL(value);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/"
    || (url.protocol !== "https:" && !(local && url.protocol === "http:"))) {
    throw new Error("Expected a protected service origin");
  }
  return url.origin;
}

export function feedbackAgent(config: AgentConfig, transport: Transport) {
  const origin = serviceOrigin(config.origin);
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
    async submit(scope: Scope, sessionId: string, key: string, facts: object) {
      const response = await request(scope, `/v1/sessions/${sessionId}/turns`, z.object({ turn }), 202, {
        input: [{ type: "text", text: JSON.stringify(facts) }], metadata: { diandiFeedbackKey: key },
        busyPolicy: "reject", stream: false,
      }, key);
      if (response && matches(response.turn, sessionId, key)) return response.turn.id;
    },
    async find(scope: Scope, sessionId: string, key: string) {
      const page = await request(scope, `/v1/sessions/${sessionId}/turns?limit=2`, turns, 200);
      const [value] = page?.data ?? [];
      if (page?.nextCursor === null && page.data.length === 1 && value && matches(value, sessionId, key)) return value.id;
    },
    async observe(scope: Scope, sessionId: string, turnId: string, key: string): Promise<z.infer<typeof outcomeSchema> | undefined> {
      const value = await request(scope, `/v1/sessions/${sessionId}/turns/${turnId}`, turn, 200);
      if (!value || value.id !== turnId || !matches(value, sessionId, key) || value.status === "inProgress") return;
      if (value.status !== "completed" || value.stopReason !== "end_turn") return { status: "failed" };
      const page = await request(scope, `/v1/sessions/${sessionId}/items?turnId=${turnId}&limit=${itemLimit}`, items, 200);
      if (!page || page.data.length >= itemLimit) return;
      const finalItems = page.data.filter(item => item.type === "agentMessage" && item.phase === "finalAnswer"
        && item.status === "completed" && item.sessionId === sessionId && item.turnId === turnId && item.text?.trim());
      const [item] = finalItems;
      if (finalItems.length === 1 && item?.text) return { status: "completed", itemId: item.id, text: item.text };
    },
  };
}
