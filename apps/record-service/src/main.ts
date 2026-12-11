import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Pool } from "pg";
import { z } from "zod";
import { transaction } from "../../../src/db.ts";
import { createVerifier, currentScope } from "./auth.ts";
import { connectRecordDatabase, verifyRecordDatabase } from "./db.ts";
import { createRecordFeedback } from "./feedback.ts";
import { historyQuerySchema, historySigningKeySchema, serviceOrigin } from "./feedback-agent.ts";
import { invalid, keySchema, notFound, parseKey, parseOperation, readJson, RecordError, weightReviewRequest } from "./protocol.ts";
import { readOperation, readRecord, submit } from "./records.ts";

const overrideHeaders = ["x-user-id", "x-owner-id", "x-tenant-id", "x-subject-id", "x-about-entity-id", "x-grant-id", "x-authority-kind"];
const operationsPath = "/v1/record-operations";
const drinkPath = /^\/v1\/drink-feedback\/([^/]+)$/;
const weightPath = /^\/v1\/weight-feedback\/([^/]+)$/;
const feedbackAgent = z.object({
  origin: z.string().transform(serviceOrigin), tenantId: keySchema, apiKey: z.string().min(7).max(512)
    .regex(/^[A-Za-z0-9._~-]+$/), id: keySchema, version: z.number().int().positive(),
  historySigningKey: historySigningKeySchema.optional(),
}).strict();
const drinkRequest = z.object({
  amount: z.string(), occurred_at: z.string(), timezone: z.string(), requested: z.boolean(), history_query: historyQuerySchema.optional(),
}).strict();

function json(response: ServerResponse, status: number, body: object) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

async function handle(database: Pool, verify: ReturnType<typeof createVerifier>, request: IncomingMessage, response: ServerResponse,
  feedback: ReturnType<typeof createRecordFeedback> | undefined) {
  const requestId = randomUUID();
  try {
    const authorization = request.headersDistinct.authorization?.length === 1 ? request.headers.authorization : undefined;
    const identity = await verify(authorization);
    if (overrideHeaders.some(name => Object.hasOwn(request.headers, name))) throw invalid();
    const url = new URL(request.url ?? "/", "http://localhost");
    const drink = drinkPath.exec(url.pathname);
    if (drink && feedback && !url.search) {
      const key = parseKey(drink[1]);
      if (request.method === "POST") {
        const input = drinkRequest.safeParse(await readJson(request));
        if (!input.success) throw invalid();
        const { requested, history_query: historyQuery, ...fields } = input.data;
        json(response, 200, await feedback.submit(authorization!, key, { ...fields, kind: "confirmed_drink", unit: "ml" }, requested, historyQuery));
        return;
      }
      if (request.method === "GET") {
        if (request.headers["transfer-encoding"] || (request.headers["content-length"] && request.headers["content-length"] !== "0")) throw invalid();
        json(response, 200, await feedback.read(authorization!, key));
        return;
      }
      throw notFound();
    }
    const weight = weightPath.exec(url.pathname);
    if (weight && feedback && !url.search) {
      const key = parseKey(weight[1]);
      if (request.method === "POST") {
        const input = weightReviewRequest.safeParse(await readJson(request));
        if (!input.success) throw invalid();
        json(response, 200, await feedback.submitWeight(authorization!, key, input.data));
        return;
      }
      if (request.method === "GET") {
        if (request.headers["transfer-encoding"] || (request.headers["content-length"] && request.headers["content-length"] !== "0")) throw invalid();
        json(response, 200, await feedback.readWeight(authorization!, key));
        return;
      }
      throw notFound();
    }
    if (request.method === "POST" && url.pathname === operationsPath && !url.search) {
      if (request.headersDistinct["idempotency-key"]?.length !== 1) throw invalid();
      const key = parseKey(request.headers["idempotency-key"]);
      const input = parseOperation(await readJson(request));
      const result = await transaction(database, async client => submit(client, await currentScope(client, identity), key, input));
      json(response, result.status, result.body);
      return;
    }
    if (request.method !== "GET") throw notFound();
    if (request.headers["transfer-encoding"] || (request.headers["content-length"] && request.headers["content-length"] !== "0")) throw invalid();
    const path = /^\/v1\/(record-operations|records)\/([^/]+)$/.exec(url.pathname);
    const selectors = [...url.searchParams];
    if (url.pathname === operationsPath && selectors.length === 1 && selectors[0]?.[0] === "client_operation_id") {
      const key = parseKey(selectors[0][1]);
      const body = await transaction(database, async client => readOperation(client, await currentScope(client, identity),
        "client_operation_id", key), true);
      json(response, 200, body);
      return;
    }
    if (!path || url.search) throw notFound();
    const id = parseKey(path[2]);
    const body = await transaction(database, async client => {
      const scope = await currentScope(client, identity);
      return path[1] === "records" ? readRecord(client, scope, id) : readOperation(client, scope, "operation_id", id);
    }, true);
    json(response, 200, body);
  } catch (error) {
    request.resume();
    const safe = error instanceof RecordError ? error : new RecordError(503, "SERVICE_UNAVAILABLE", "Record service is unavailable.");
    if (response.destroyed) return;
    if (safe.status === 401) response.setHeader("www-authenticate", "Bearer");
    json(response, safe.status, { request_id: requestId, error: { code: safe.code, message: safe.message } });
  }
}

if (import.meta.main) {
  let database: Pool | undefined;
  let server: Server | undefined;
  try {
    database = connectRecordDatabase(process.env.RECORD_DATABASE_URL ?? "");
    const port = Number(process.env.RECORD_PORT ?? 8084);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid RecordService port");
    const recordAuth: unknown = JSON.parse(process.env.RECORD_AUTH_CONFIG ?? "");
    const verify = createVerifier(recordAuth);
    const agent = process.env.RECORD_FEEDBACK_CONFIG === undefined ? undefined
      : feedbackAgent.parse(JSON.parse(process.env.RECORD_FEEDBACK_CONFIG));
    if (agent?.historySigningKey && process.env.NODE_ENV === "production") {
      throw new Error("Hydration history is only available for local development");
    }
    await verifyRecordDatabase(database);
    if (agent) await database.query("SELECT history_query_hash,review_record_id,review_record_version FROM record_feedback LIMIT 0");
    if (agent?.historySigningKey) await database.query("SELECT record_id,tenant_id,owner_id,document FROM record_outbox LIMIT 0");
    const pool = database;
    let feedback: ReturnType<typeof createRecordFeedback> | undefined;
    const listener = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, (request, response) => {
      void handle(pool, verify, request, response, feedback).catch(() => response.destroy());
    });
    server = listener;
    const ready = once(listener, "listening");
    listener.listen(port, "127.0.0.1");
    await ready;
    const recordOrigin = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
    if (agent) feedback = createRecordFeedback({ database: pool, recordOrigin, recordAuth, agent });
    process.stdout.write(`RecordService listening at ${recordOrigin}\n`);
    let stopping = false;
    function stop() {
      if (stopping) return;
      stopping = true;
      listener.close(() => { void pool.end().catch(() => { process.exitCode = 1; }); });
    }
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  } catch {
    server?.closeAllConnections();
    server?.close();
    await database?.end();
    process.stderr.write("RecordService startup failed. Verify the database, migration, and trusted identity configuration.\n");
    process.exitCode = 1;
  }
}
