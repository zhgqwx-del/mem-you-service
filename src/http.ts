import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import type { Pool } from "pg";
import { authorize, credential, type Scope } from "./auth.ts";
import { prepareContext, validateContext } from "./context.ts";
import { transaction } from "./db.ts";
import { readEvidence } from "./evidence.ts";
import { receiveExternal } from "./import.ts";
import type { LifecycleAdmission } from "./lifecycle-admission.ts";
import { acknowledgeChanges, readChanges, registerConsumer } from "./lifecycle-consumers.ts";
import { eraseSource, observeLifecycleOperation, revokeGrant } from "./lifecycle-operations.ts";
import { rememberHydration, reviseHydration } from "./memories.ts";
import { readNativeChatEvidence } from "./native-chat-derivations.ts";
import { checkNativeChat, controlNativeChat, listDeletedNativeChats } from "./native-chat-lifecycle.ts";
import { nativeRecoveryUnavailable, type NativeChatRecovery } from "./native-chat-recovery.ts";
import type { RetrievalIndexGate } from "./retrieval-index.ts";
import { ApiError, id, idempotencyKey, invalid, missing, parseEvidence, parsePrepare, parseSource, parseValidate, tooLarge, unsupported } from "./protocol.ts";
import { observeOperation, writeSync, type Fault } from "./sources.ts";

const disabledPosts = new Set([
  "/v1/forget",
  "/v1/search", "/v1/facts:query", "/v1/access:apply", "/v1/history:run", "/v1/consumers:register",
]);
const disabledOperation = /^\/v1\/(history-runs\/[^/]+:cancel|consumers\/[^/]+:(ack|reset|heartbeat))$/;
const capabilities = {
  memory_api_versions: ["v1"],
  mcp: { transports: [], endpoint: null, protocol_revisions: [], stdio_bridge_supported: false },
  features: ["source_mirror", "evidence_batch_get", "context_prepare", "bundle_validate", "remember", "revise"],
  history: { supported_modes: [], repair_kinds: [], automatic_discovery: false, context_repair: false,
    pre_registration_bootstrap: false, mutable_origins: false },
  limits: { source_content_bytes: 16384, batch_items: 32, batch_body_bytes: 262144,
    context_default_deadline_ms: 1800, context_max_deadline_ms: 3000, context_default_token_budget: 1200,
    context_max_token_budget: 4000, context_default_max_items: 8, context_max_items: 20, bundle_ttl_seconds: 300 },
  tokenizers: [], consumer_profiles: [],
};

async function jsonBody(request: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  if (Number(request.headers["content-length"]) > limit) { request.resume(); throw tooLarge(); }
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > limit) { request.resume(); throw tooLarge(); }
    chunks.push(buffer);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw invalid("Expected a valid JSON request body.");
  }
}

function emptyBody(request: IncomingMessage) {
  if (Number(request.headers["content-length"]) > 0 || request.headers["transfer-encoding"]) {
    request.resume();
    throw invalid("This endpoint does not accept a request body.");
  }
}

function emptyQuery(url: URL) {
  if (url.searchParams.size > 0) throw new ApiError(400, "UNKNOWN_FIELD", "This endpoint does not accept query parameters.");
}

function contextScope(request: IncomingMessage): Scope | undefined {
  const tenant = request.headers["x-diandi-expected-tenant"];
  const owner = request.headers["x-diandi-expected-owner"];
  if (tenant === undefined && owner === undefined) return undefined;
  const parsedTenant = id.safeParse(tenant);
  const parsedOwner = id.safeParse(owner);
  if (!parsedTenant.success || !parsedOwner.success) throw invalid("Provide both configured context scope identifiers.");
  return { tenant_id: parsedTenant.data, owner_id: parsedOwner.data };
}

function nativeScope(request: IncomingMessage): Scope {
  const scope = contextScope(request);
  if (!scope) throw invalid("Provide the configured native chat tenant and owner identifiers.");
  return scope;
}

function getPoll(url: URL) {
  for (const key of url.searchParams.keys()) {
    if (key !== "wait_ms" && key !== "after_revision") throw new ApiError(400, "UNKNOWN_FIELD", "Unknown query parameter.");
    if (url.searchParams.getAll(key).length !== 1) throw invalid("Duplicate query parameter.");
  }
  const integer = (key: string, min: number, max: number) => {
    const value = url.searchParams.get(key);
    if (value === null) return undefined;
    const n = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) throw invalid("Invalid query integer.");
    return n;
  };
  return { wait: integer("wait_ms", 0, 10_000) ?? 0, after: integer("after_revision", 1, Number.MAX_SAFE_INTEGER) };
}

function json(response: ServerResponse, status: number, requestId: string, body: object) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify({ api_version: "v1", request_id: requestId, server_time: new Date().toISOString(), ...body }));
}

export async function handleMemoryRequest(database: Pool, request: IncomingMessage, response: ServerResponse, fault?: Fault,
  lifecycle?: LifecycleAdmission, enableNativeChat = false, enableNativeChatDerivation = false, nativeRecovery?: NativeChatRecovery,
  retrievalIndex?: RetrievalIndexGate) {
  const requestId = randomUUID();
  // Read bounded bodies before admission and hold admission only while handling an observation or mutation.
  const admit = <T>(handler: () => Promise<T>) => lifecycle ? lifecycle.run(handler) : handler();
  const ok = async (handler: () => Promise<object>) => json(response, 200, requestId, await admit(handler));
  const dispatch = async () => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const path = url.pathname;
    const checkpoint = request.headers["x-diandi-recovery-checkpoint"];
    const recoveryNext = request.method === "POST" && path === "/v1/native-chat:recovery-next";
    const sourceWrite = request.method === "POST" && path === "/v1/sources:upsert";
    const recoveryReplay = sourceWrite && checkpoint !== undefined;
    if (nativeRecovery?.catchingUp && !recoveryNext && !recoveryReplay) throw nativeRecoveryUnavailable();
    if (recoveryNext || recoveryReplay) {
      if (!nativeRecovery) throw unsupported();
      nativeRecovery.checkCheckpoint(checkpoint);
    }
    const auth = credential(request.headers);
    const journal = lifecycle?.journal;
    const requestKey = () => idempotencyKey(typeof request.headers["idempotency-key"] === "string" ? request.headers["idempotency-key"] : undefined);
    if (recoveryNext && nativeRecovery) {
      emptyQuery(url);
      const payload = await jsonBody(request, 4_096);
      return ok(() => nativeRecovery.nextFor(auth, nativeScope(request), payload));
    }
    if (sourceWrite) {
      emptyQuery(url);
      const key = requestKey();
      const input = parseSource(await jsonBody(request, 65_536), enableNativeChat);
      const scope = input.origin_ref ? nativeScope(request) : undefined;
      const result = await admit(async () => {
        if (recoveryReplay && nativeRecovery) {
          const body = await nativeRecovery.replay(auth, nativeScope(request), input, key, fault);
          return { status: 200, body };
        }
        const body = input.mode === "sync" ? await writeSync(database, auth, key, input, fault, scope, enableNativeChatDerivation, nativeRecovery)
          : await receiveExternal(database, auth, key, input, fault);
        return { status: body.status === "accepted" ? 202 : 200, body };
      });
      return json(response, result.status, requestId, result.body);
    }
    if (request.method === "POST" && enableNativeChat && journal) {
      if (path === "/v1/native-chat:evidence") {
        if (!enableNativeChatDerivation) throw unsupported();
        emptyQuery(url);
        const payload = await jsonBody(request, 4_096);
        return ok(() => readNativeChatEvidence(database, auth, payload, nativeScope(request)));
      }
      if (path === "/v1/native-chat:control") {
        emptyQuery(url);
        const key = requestKey();
        const payload = await jsonBody(request, 4_096);
        return ok(() => controlNativeChat(database, journal, auth, key, payload, nativeScope(request), fault));
      }
      if (path === "/v1/native-chat:check") {
        emptyQuery(url);
        const payload = await jsonBody(request, 4_096);
        return ok(() => checkNativeChat(database, auth, payload, nativeScope(request)));
      }
      if (path === "/v1/native-chat:deleted") {
        emptyQuery(url);
        const payload = await jsonBody(request, 4_096);
        return ok(() => listDeletedNativeChats(database, auth, payload, nativeScope(request)));
      }
    }
    if (request.method === "POST" && path === "/v1/evidence:batchGet") {
      emptyQuery(url);
      const payload = parseEvidence(await jsonBody(request, 262_144));
      json(response, 200, requestId, await readEvidence(database, auth, payload, lifecycle, retrievalIndex));
      return;
    }
    if (request.method === "POST" && path === "/v1/context:prepare") {
      emptyQuery(url);
      const key = requestKey();
      const input = parsePrepare(await jsonBody(request, 16_384));
      json(response, 200, requestId, await prepareContext(database, auth, key, input, contextScope(request), lifecycle, retrievalIndex));
      return;
    }
    if (request.method === "POST" && path === "/v1/bundles:validate") {
      emptyQuery(url);
      const input = parseValidate(await jsonBody(request, 16_384));
      json(response, 200, requestId, await validateContext(database, auth, input, contextScope(request), lifecycle, retrievalIndex));
      return;
    }
    if (journal) {
      if (request.method === "POST" && path === "/v1/forget") {
        emptyQuery(url);
        const key = requestKey();
        const payload = await jsonBody(request, 4_096);
        return ok(() => eraseSource(database, journal, auth, key, payload, contextScope(request), fault));
      }
      if (request.method === "POST" && path === "/v1/access:apply") {
        emptyQuery(url);
        const key = requestKey();
        const payload = await jsonBody(request, 4_096);
        return ok(() => revokeGrant(database, journal, auth, key, payload, contextScope(request), fault));
      }
      if (request.method === "POST" && path === "/v1/consumers:register") {
        emptyQuery(url);
        const key = requestKey();
        const payload = await jsonBody(request, 4_096);
        return ok(() => registerConsumer(database, auth, key, payload, contextScope(request)));
      }
      const ack = /^\/v1\/consumers\/([^/]+):ack$/.exec(path);
      if (request.method === "POST" && ack) {
        emptyQuery(url);
        const consumer = id.safeParse(ack[1]);
        if (!consumer.success) throw invalid("Invalid consumer identifier.");
        const key = requestKey();
        const payload = await jsonBody(request, 16_384);
        return ok(() => acknowledgeChanges(database, auth, consumer.data, key, payload, contextScope(request)));
      }
      if (request.method === "GET" && path === "/v1/changes") {
        emptyBody(request);
        for (const param of url.searchParams.keys()) {
          if (!["consumer_id", "cursor", "limit"].includes(param)) throw new ApiError(400, "UNKNOWN_FIELD", "Unknown query parameter.");
          if (url.searchParams.getAll(param).length !== 1) throw invalid("Duplicate query parameter.");
        }
        const consumer = id.safeParse(url.searchParams.get("consumer_id"));
        const cursor = id.optional().safeParse(url.searchParams.get("cursor") ?? undefined);
        const limit = url.searchParams.get("limit") ?? "100";
        if (!consumer.success || !cursor.success || !/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > 200) {
          throw invalid("Invalid change feed query.");
        }
        return ok(() => readChanges(database, auth, consumer.data, cursor.data, Number(limit), contextScope(request)));
      }
    }
    if (request.method === "POST" && path === "/v1/memories:remember") {
      emptyQuery(url);
      const key = requestKey();
      const payload = await jsonBody(request, 16_384);
      return ok(() => rememberHydration(database, auth, key, payload));
    }
    const revision = /^\/v1\/memories\/([^/]+):revise$/.exec(path);
    if (request.method === "POST" && revision) {
      emptyQuery(url);
      const memoryId = id.safeParse(revision[1]);
      if (!memoryId.success) throw invalid("Invalid memory identifier.");
      const key = requestKey();
      const payload = await jsonBody(request, 16_384);
      return ok(() => reviseHydration(database, auth, key, memoryId.data, payload));
    }
    const target = /^\/v1\/operations\/([^/]+)$/.exec(path);
    if (request.method === "GET" && target) {
      emptyBody(request);
      const operationId = id.safeParse(target[1]);
      if (!operationId.success) throw invalid("Invalid operation identifier.");
      const { wait, after } = getPoll(url);
      if (journal) {
        const control = await admit(() => observeLifecycleOperation(database, auth, operationId.data));
        if (control) {
          json(response, 200, requestId, control);
          return;
        }
      }
      const deadline = performance.now() + wait;
      const observe = () => admit(() => observeOperation(database, auth, operationId.data));
      let state = await observe();
      while (!response.destroyed && wait > 0 && performance.now() < deadline
        && (after === undefined ? state.status === "accepted" : state.revision <= after)) {
        await delay(Math.min(25, Math.max(0, deadline - performance.now())));
        if (!response.destroyed) state = await observe();
      }
      if (!response.destroyed) json(response, 200, requestId, state);
      return;
    }
    if (request.method === "GET" && path === "/v1/capabilities") {
      emptyBody(request);
      emptyQuery(url);
      return ok(async () => {
        await transaction(database, (client) => authorize(client, auth, "service.discover"), true);
        return journal ? { ...capabilities, features: [...capabilities.features, "forget", "changes", "consumer_ack"],
          consumer_profiles: ["local_hydration_lifecycle", "local_weight_lifecycle"] } : capabilities;
      });
    }
    if ((request.method === "POST" && (disabledPosts.has(path) || disabledOperation.test(path)))
      || (request.method === "GET" && path === "/v1/changes")) {
      await admit(() => transaction(database, (client) => authorize(client, auth, "service.discover"), true));
      request.resume();
      throw unsupported();
    }
    request.resume();
    throw missing();
  };
  try {
    await dispatch();
  } catch (error) {
    if (response.destroyed) return;
    request.resume();
    const failure = error instanceof ApiError ? error
      : new ApiError(503, "SERVICE_UNAVAILABLE", "Memory service is temporarily unavailable.", true);
    json(response, failure.status, requestId, {
      error: { code: failure.code, message: failure.message, retryable: failure.retryable,
        ...(failure.details ? { details: failure.details } : {}) },
    });
  }
}
