import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import pg from "pg";
import type { Pool } from "pg";
import { connectDatabase, migrateDatabase } from "../../../src/db.ts";
import { rebuildRetrievalIndex } from "../../../src/retrieval-index.ts";
import type { fixtureMemoryRoles } from "../../../test/d4/ordered-worker-fixture.ts";
import { assertRoleConfiguration, observeRole } from "../../../test/d4/process-limits.ts";
import type { AgentConfig } from "../src/feedback-agent.ts";
import { migrateRecordDatabase } from "../src/db.ts";
import { alice, bob, issuer } from "./issuer.ts";

export async function eventually<T>(read: () => Promise<T>, timeout = 7_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await delay(35);
  } while (Date.now() < deadline);
  throw new Error("Timed out waiting for a durable integration result");
}

function start(entry: URL, env: NodeJS.ProcessEnv, match: RegExp) {
  const child = spawn(process.execPath, [fileURLToPath(entry)], { env, stdio: ["ignore", "pipe", "pipe"] });
  const exited = once(child, "exit");
  let output = "";
  let failed = "";
  child.stderr.on("data", chunk => { failed = (failed + String(chunk)).slice(-3000); });
  const ready = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Contract service readiness timed out: " + entry.pathname)), 8_000);
    child.stdout.on("data", chunk => {
      output += String(chunk);
      const line = match.exec(output);
      if (line) { clearTimeout(timer); resolve(line[1] ?? ""); }
    });
    void exited.then(([code]) => {
      clearTimeout(timer);
      reject(new Error(`Contract service exited (${code}): ${entry.pathname}\n${failed}`));
    }, error => { clearTimeout(timer); reject(error); });
  });
  return {
    ready,
    errors: () => failed,
    output: () => output,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGTERM");
      const hard = setTimeout(() => child.kill("SIGKILL"), 3_000);
      try { await exited; } finally { clearTimeout(hard); }
    },
  };
}

function fixtureTarget() {
  const supplied = process.env.RECORD_TEST_DATABASE_URL;
  assert.ok(supplied, "Set RECORD_TEST_DATABASE_URL to the admin connection of a disposable PostgreSQL 17 instance");
  const base = new URL(supplied);
  const host = base.searchParams.get("host");
  assert.equal(base.protocol, "postgresql:");
  assert.equal(base.pathname, "/postgres");
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(base.hostname));
  assert.ok(!host || host.startsWith("/private/tmp/") || host.startsWith("/tmp/"), "Expected a local isolated PostgreSQL target");
  return base;
}

function quote(name: string) {
  assert.match(name, /^[a-z][a-z0-9_]+$/);
  return '"' + name + '"';
}

type FixtureAccounts = { a: string; b: string };
type NativeChatFixture = { sourceSystemId: string; agentId: string; token: string; reader: string; controlToken: string;
  evidenceToken?: string };

export async function environment(t: TestContext, feedbackAgent?: AgentConfig, historyReaders?: FixtureAccounts,
  lifecycle?: { agentId: string; cleanup: FixtureAccounts; domains?: string[] }, nativeChat?: NativeChatFixture) {
  const orderedWorker = process.env.MEMORY_FIXTURE_ORDERED_WORKER;
  assert.ok(orderedWorker === undefined || orderedWorker === "process", "Invalid test ordered worker mode");
  assertRoleConfiguration();
  if (process.env.D4_API_CGROUP) assert.equal(orderedWorker, "process", "P0 role limits require the split worker");
  const base = fixtureTarget();
  const admin = new pg.Pool({ connectionString: base.toString(), connectionTimeoutMillis: 2_000 });
  const suffix = randomBytes(6).toString("hex");
  const createdDatabases: string[] = [];
  const createdRoles: string[] = [];
  const pools: Pool[] = [];
  const servers: ReturnType<typeof start>[] = [];
  const managedRetrieval = process.env.DIANDI_FIXTURE_RETRIEVAL_INDEX === "1";
  const ledgerDir = lifecycle || nativeChat || managedRetrieval || orderedWorker
    ? await realpath(await mkdtemp(join(tmpdir(), "diandi-lifecycle-"))) : undefined;
  const nativeLedgerDir = nativeChat?.evidenceToken ? await realpath(await mkdtemp(join(tmpdir(), "diandi-native-recovery-"))) : undefined;
  t.after(async () => {
    try {
      for (const server of servers.reverse()) await server.stop();
      await Promise.all(pools.map(pool => pool.end()));
      for (const name of createdDatabases.reverse()) await admin.query("DROP DATABASE " + quote(name));
      for (const name of createdRoles.reverse()) await admin.query("DROP ROLE " + quote(name));
    } finally {
      await admin.end();
      if (ledgerDir) await rm(ledgerDir, { recursive: true, force: true });
      if (nativeLedgerDir) await rm(nativeLedgerDir, { recursive: true, force: true });
    }
  });
  const version = (await admin.query("SHOW server_version_num")).rows[0].server_version_num;
  assert.equal(Math.floor(Number(version) / 10_000), 17);
  const prodName = "record_test_" + suffix;
  const memoName = "memory_test_" + suffix;

  async function role(label: string, db: string) {
    const name = "ac08_" + label + "_" + suffix;
    const password = randomBytes(24).toString("hex");
    await admin.query(`CREATE ROLE ${quote(name)} LOGIN PASSWORD '${password}' NOINHERIT`);
    createdRoles.push(name);
    const url = new URL(base);
    url.pathname = "/" + db;
    url.username = name;
    url.password = password;
    return { name: quote(name), url: url.toString() };
  }

  const ro = await role("r_owner", prodName);
  const api = await role("api", prodName);
  const worker = await role("worker", prodName);
  const ra = await role("r_audit", prodName);
  const mo = await role("m_owner", memoName);
  const mem = await role("memory", memoName);
  const ma = await role("m_audit", memoName);
  for (const [name, owner, roles] of [[prodName, ro, [api, worker, ra]], [memoName, mo, [mem, ma]]] as const) {
    await admin.query(`CREATE DATABASE ${quote(name)} OWNER ${owner.name}`);
    createdDatabases.push(name);
    await admin.query(`REVOKE ALL ON DATABASE ${quote(name)} FROM PUBLIC`);
    await admin.query(`GRANT CONNECT ON DATABASE ${quote(name)} TO ${roles.map(role => role.name).join(",")}`);
  }
  function database(url: string, schema: string) {
    const pool = connectDatabase(url, schema);
    pools.push(pool);
    return pool;
  }
  const productOwner = database(ro.url, "record_data");
  const memoryOwner = database(mo.url, "memory_data");
  await migrateRecordDatabase(productOwner);
  await migrateDatabase(memoryOwner, "memory_data");
  await productOwner.query(`GRANT USAGE ON SCHEMA record_data TO ${api.name}, ${worker.name}, ${ra.name};
    GRANT SELECT ON ALL TABLES IN SCHEMA record_data TO ${ra.name};
    GRANT SELECT ON schema_migrations, accounts, record_streams, record_operations, records, record_receipts TO ${api.name};
    GRANT INSERT ON record_operations, records, record_receipts, record_outbox TO ${api.name};
    GRANT SELECT (record_id,tenant_id,owner_id,document) ON record_outbox TO ${api.name};
    GRANT SELECT, INSERT ON record_feedback TO ${api.name};
    GRANT UPDATE (operation_id, phase, session_id, turn_id, outcome) ON record_feedback TO ${api.name};
    GRANT UPDATE (last_sequence) ON record_streams TO ${api.name};
    GRANT SELECT ON schema_migrations, record_outbox TO ${worker.name};
    GRANT UPDATE (memory_operation_id, applied_at) ON record_outbox TO ${worker.name}`);
  if (lifecycle?.domains?.includes("health.weight")) {
    await productOwner.query(`GRANT UPDATE (document) ON records TO ${api.name};
      GRANT SELECT (applied_at) ON record_outbox TO ${api.name}`);
  }
  await memoryOwner.query(`GRANT USAGE ON SCHEMA memory_data TO ${mem.name}, ${ma.name};
    GRANT SELECT ON ALL TABLES IN SCHEMA memory_data TO ${mem.name}, ${ma.name};
    GRANT INSERT, UPDATE ON ALL TABLES IN SCHEMA memory_data TO ${mem.name};
    REVOKE INSERT, UPDATE ON index_generation, retrieval_projection, retrieval_canonical_input FROM ${mem.name};
    GRANT USAGE ON ALL SEQUENCES IN SCHEMA memory_data TO ${mem.name}`);

  const local = issuer();
  const memoryTokens = Object.fromEntries(["importA", "importB", "readA", "readB", "model"]
    .map(name => [name, randomBytes(24).toString("hex")])) as Record<"importA" | "importB" | "readA" | "readB" | "model", string>;
  if (historyReaders) {
    memoryTokens.readA = historyReaders.a;
    memoryTokens.readB = historyReaders.b;
  }
  const lifecycleControls = lifecycle ? {
    a: { erase: randomBytes(24).toString("hex"), access: randomBytes(24).toString("hex") },
    b: { erase: randomBytes(24).toString("hex"), access: randomBytes(24).toString("hex") },
  } : undefined;
  for (const [account, importer, reader] of [[alice, memoryTokens.importA, memoryTokens.readA], [bob, memoryTokens.importB, memoryTokens.readB]] as const) {
    await productOwner.query(`INSERT INTO accounts (identity_issuer,identity_subject,tenant_id,owner_id,self_subject_id)
      VALUES ($1,$2,$3,$4,$5)`, [local.config.issuer, account.subject, account.tenant_id, account.owner_id, account.self_subject_id]);
    await productOwner.query("INSERT INTO record_streams (tenant_id,owner_id,stream_id,last_sequence) VALUES ($1,$2,$3,10)",
      [account.tenant_id, account.owner_id, account.stream]);
    await memoryOwner.query(`INSERT INTO external_streams (tenant_id,owner_id,stream_id,system_id,applied_through_seq,highest_received_seq)
      VALUES ($1,$2,$3,'diandi-record-service',10,10)`, [account.tenant_id, account.owner_id, account.stream]);
    const fixtureAccount = account === alice ? "a" : "b";
    const controls = lifecycleControls?.[fixtureAccount];
    const grants: [string, string, string[]][] = [[importer, "trusted_importer", ["source.write", "operation.read"]],
      [reader, "trusted_adapter", ["operation.read", "evidence.read", ...(historyReaders ? ["context.read"] : []),
        ...(lifecycle ? ["consumer.manage"] : [])]]];
    if (account === alice) grants.push([memoryTokens.model, "model_tool", ["source.write"]]);
    if (controls) grants.push([controls.erase, "trusted_adapter", ["memory.erase", "operation.read", "evidence.read"]]);
    for (const [token, caller, actions] of grants) {
      const hash = createHash("sha256").update(token).digest("hex");
      await memoryOwner.query(`INSERT INTO grants (token_hash,tenant_id,owner_id,grant_id,agent_id,caller_type,policy_epoch,actions,entities,domains,streams)
        VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8,$9,$10)`, [hash, account.tenant_id, account.owner_id, hash.slice(0, 16), lifecycle?.agentId ?? "ac08-agent", caller,
        actions, [account.self_subject_id], lifecycle?.domains ?? ["hydration"], [account.stream]]);
    }
    if (lifecycle && controls) {
      for (const [token, actions] of [[controls.access, ["access.manage"]],
        [lifecycle.cleanup[fixtureAccount], ["changes.read", "consumer.ack"]]] as const) {
        await memoryOwner.query(`INSERT INTO lifecycle_service_clients (token_hash,tenant_id,owner_id,agent_id,actions)
          VALUES ($1,$2,$3,$4,$5)`, [createHash("sha256").update(token).digest("hex"), account.tenant_id,
          account.owner_id, lifecycle.agentId, actions]);
      }
    }
  }
  if (nativeChat) {
    const nativeGrants: [string, string, string[]][] = [
      [nativeChat.token, "fixture-native-writer", ["source.write",
        ...(nativeChat.evidenceToken ? ["memory.write", "memory.revise"] : [])]],
      [nativeChat.reader, "fixture-native-reader", ["evidence.read", "context.read"]],
    ];
    if (nativeChat.evidenceToken) nativeGrants.push([nativeChat.evidenceToken, "fixture-native-evidence", ["evidence.read"]]);
    for (const [token, grantId, actions] of nativeGrants) {
      await memoryOwner.query(`INSERT INTO grants (token_hash,tenant_id,owner_id,grant_id,agent_id,caller_type,policy_epoch,actions,entities,domains,streams)
        VALUES ($1,$2,$3,$4,$5,'trusted_adapter',1,$6,$7,ARRAY['conversation.input'],ARRAY[]::text[])`,
      [createHash("sha256").update(token).digest("hex"), alice.tenant_id, alice.owner_id, grantId,
        nativeChat.agentId, actions, [alice.self_subject_id]]);
    }
    await memoryOwner.query(`INSERT INTO native_chat_registrations (tenant_id,owner_id,grant_id,source_system_id,entity_id)
      VALUES ($1,$2,'fixture-native-writer',$3,$4)`, [alice.tenant_id, alice.owner_id, nativeChat.sourceSystemId, alice.self_subject_id]);
    if (nativeChat.evidenceToken) await memoryOwner.query(`INSERT INTO native_chat_registrations
      (tenant_id,owner_id,grant_id,source_system_id,entity_id)
      VALUES ($1,$2,'fixture-native-evidence',$3,$4)`, [alice.tenant_id, alice.owner_id, nativeChat.sourceSystemId, alice.self_subject_id]);
    await memoryOwner.query(`INSERT INTO lifecycle_service_clients (token_hash,tenant_id,owner_id,agent_id,actions)
      VALUES ($1,$2,$3,$4,ARRAY['native_chat.control'])`,
      [createHash("sha256").update(nativeChat.controlToken).digest("hex"), alice.tenant_id, alice.owner_id, nativeChat.agentId]);
  }

  const productApi = database(api.url, "record_data");
  const productAudit = database(ra.url, "record_data");
  const memoryAudit = database(ma.url, "memory_data");
  const misplacedRole = new URL(api.url);
  misplacedRole.pathname = "/" + memoName;
  await assert.rejects(database(misplacedRole.toString(), "memory_data").query("SELECT 1"), { code: "42501" });
  await assert.rejects(productAudit.query("SELECT * FROM pg_catalog.pg_authid"), { code: "42501" });
  await assert.rejects(productAudit.query("UPDATE accounts SET active=false"), { code: "42501" });
  if (managedRetrieval) {
    assert.ok(ledgerDir);
    await rebuildRetrievalIndex(memoryOwner, ledgerDir);
  }
  function startMemory(port: string, workerIntervalMs?: number) {
    const fixtureServer = Boolean(orderedWorker) || workerIntervalMs !== undefined;
    const entry = fixtureServer ? "../../../test/contract/server-child.ts" : "../../../src/main.ts";
    const portSettings = fixtureServer ? { MEMORY_FIXTURE_PORT: port, MEMORY_FIXTURE_INTERVAL: String(workerIntervalMs ?? 25) }
      : { MEMORY_PORT: port };
    const server = start(new URL(entry, import.meta.url), {
      MEMORY_DATABASE_URL: mem.url, MEMORY_DB_SCHEMA: "memory_data", ...portSettings,
      ...(orderedWorker ? { MEMORY_FIXTURE_ORDERED_WORKER: orderedWorker,
        D4_API_CGROUP: process.env.D4_API_CGROUP, D4_WORKER_CGROUP: process.env.D4_WORKER_CGROUP,
        D4_POSTGRES_CGROUP: process.env.D4_POSTGRES_CGROUP } : {}),
      ...(ledgerDir ? { MEMORY_CONTROL_LEDGER_DIR: ledgerDir } : {}),
      ...(managedRetrieval ? { MEMORY_ENABLE_RETRIEVAL_INDEX: "1" } : {}),
      ...(nativeLedgerDir ? { MEMORY_NATIVE_RECOVERY_LEDGER_DIR: nativeLedgerDir } : {}),
      ...(nativeChat ? { MEMORY_ENABLE_NATIVE_CHAT: "1" } : {}),
      ...(nativeChat?.evidenceToken ? { MEMORY_ENABLE_NATIVE_CHAT_DERIVATION: "1" } : {}),
    }, /Memory D1 listening at (http:\/\/127\.0\.0\.1:\d+)/);
    servers.push(server);
    return server;
  }
  async function observeMemoryRoles(server: ReturnType<typeof start>) {
    if (!orderedWorker) return;
    const line = /^Memory fixture roles (.+)$/m.exec(server.output());
    assert.ok(line, "Memory API did not report its ordered worker identity");
    const roles = JSON.parse(line[1]!) as NonNullable<Awaited<ReturnType<typeof fixtureMemoryRoles>>>;
    if (!process.env.D4_POSTGRES_CGROUP) return roles;
    const probe = await admin.connect();
    try {
      const { pid } = (await probe.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!;
      const postgresLimits = await observeRole("D4_POSTGRES_CGROUP", pid);
      return { ...roles, postgresPid: pid, postgresLimits };
    } finally { probe.release(); }
  }
  let memory = startMemory("0");
  const memoryUrl = await memory.ready;
  let roleProof = await observeMemoryRoles(memory);
  function startProduct(port: string) {
    const server = start(new URL("../src/main.ts", import.meta.url), {
      RECORD_DATABASE_URL: api.url, RECORD_PORT: port, RECORD_AUTH_CONFIG: JSON.stringify(local.config),
      ...(feedbackAgent ? { RECORD_FEEDBACK_CONFIG: JSON.stringify(feedbackAgent) } : {}),
    }, /RecordService listening at (http:\/\/127\.0\.0\.1:\d+)/);
    servers.push(server);
    return server;
  }
  let product = startProduct("0");
  const productUrl = await product.ready;

  const request = (origin: string) => async (path: string, token?: string, body?: object, key?: string, extra?: Record<string,string>) => {
    const response = await fetch(origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body ? { "content-type": "application/json" } : {}),
        ...(key ? { "idempotency-key": key } : {}), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(4_000),
    });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  const snapshot = async (pool: Pool, tables: string[]) => Object.fromEntries(await Promise.all(tables.map(async name => {
    const { rows } = await pool.query(`SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]') AS rows FROM ${quote(name)} t`);
    return [name, rows[0].rows];
  })));
  return {
    issuer: local, tokens: { a: local.token(alice.subject), b: local.token(bob.subject) },
    memoryTokens, lifecycleControls, productOwner, productApi, productAudit, memoryAudit, productUrl, memoryUrl,
    memoryRoles: () => roleProof,
    record: request(productUrl), memory: request(memoryUrl),
    async restartProduct() {
      await product.stop();
      product = startProduct(new URL(productUrl).port);
      assert.equal(await product.ready, productUrl);
    },
    stopMemory: () => memory.stop(),
    async restartMemory(workerIntervalMs?: number) {
      memory = startMemory(new URL(memoryUrl).port, workerIntervalMs);
      assert.equal(await memory.ready, memoryUrl);
      roleProof = await observeMemoryRoles(memory);
    },
    async startWorker() {
      const delivery = start(new URL("../src/worker.ts", import.meta.url), {
        RECORD_DATABASE_URL: worker.url, RECORD_MEMORY_URL: memoryUrl,
        RECORD_IMPORTERS: JSON.stringify([
          { tenant_id: alice.tenant_id, owner_id: alice.owner_id, stream_id: alice.stream, token: memoryTokens.importA },
          { tenant_id: bob.tenant_id, owner_id: bob.owner_id, stream_id: bob.stream, token: memoryTokens.importB },
        ]),
      }, /RecordService Outbox ready/);
      servers.push(delivery);
      await delivery.ready;
      return () => delivery.errors().includes("Outbox delivery is temporarily blocked");
    },
    productSnapshot: () => snapshot(productAudit, ["record_operations","records","record_receipts","record_outbox","record_streams"]),
    memorySnapshot: () => snapshot(memoryAudit, ["sources","inbox","external_streams","operations"]),
    async productCounts() {
      return (await productAudit.query(`SELECT (SELECT count(*)::int FROM record_operations) AS operations,
        (SELECT count(*)::int FROM records) AS records, (SELECT count(*)::int FROM record_receipts) AS receipts,
        (SELECT count(*)::int FROM record_outbox) AS outbox`)).rows[0];
    },
  };
}
