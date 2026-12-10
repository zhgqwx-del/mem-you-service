import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import type { Pool, PoolClient } from "pg";

export function connectDatabase(connectionString: string, schema: string): Pool {
  if (typeof connectionString !== "string" || !connectionString || !/^[a-z][a-z0-9_]{0,62}$/.test(schema)) {
    throw new Error("Set a PostgreSQL connection URL and an explicit lowercase database schema");
  }
  return new pg.Pool({ connectionString, options: `-c search_path=${schema},pg_catalog`, connectionTimeoutMillis: 2_000 });
}

export async function transaction<T>(database: Pool, use: (client: PoolClient) => Promise<T>, readOnly = false): Promise<T> {
  const client = await database.connect();
  try {
    await client.query(readOnly ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN");
    try {
      const result = await use(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  } finally {
    client.release();
  }
}

const migrations = ["001_sources.sql", "002_hydration_context.sql", "003_hydration_memory_cas.sql", "004_hydration_lifecycle.sql",
  "005_consumer_record_domain.sql", "006_native_chat_sources.sql", "007_native_chat_lifecycle.sql", "008_native_chat_derivations.sql",
  "009_native_chat_recovery.sql", "010_retrieval_index.sql", "011_source_revision_changes.sql"];
type Migration = { version: number; checksum: string; sql: string };

async function migrationFiles(): Promise<Migration[]> {
  return Promise.all(migrations.map(async (name, offset) => {
    const sql = await readFile(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
    return { version: offset + 1, checksum: createHash("sha256").update(sql).digest("hex"), sql };
  }));
}

async function appliedMigrations(database: Pool | PoolClient) {
  return (await database.query<Omit<Migration, "sql">>(
    "SELECT version, checksum FROM schema_migrations ORDER BY version",
  )).rows;
}

function verifyMigrationPrefix(applied: readonly Omit<Migration, "sql">[], expected: readonly Migration[]): void {
  if (applied.some((entry, offset) => entry.version !== expected[offset]?.version || entry.checksum !== expected[offset]?.checksum)) {
    throw new Error("Unexpected Memory migration version or checksum");
  }
}

async function verifyMajor(database: Pool) {
  const version = await database.query<{ server_version_num: string }>("SHOW server_version_num");
  if (Math.floor(Number(version.rows[0]?.server_version_num) / 10_000) !== 17) {
    throw new Error("This Memory D1 slice requires PostgreSQL 17");
  }
}

export async function migrateDatabase(database: Pool, schema: string): Promise<void> {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema)) throw new Error("Invalid schema");
  await verifyMajor(database);
  const expected = await migrationFiles();
  await transaction(database, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`memory-migration:${schema}`]);
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await client.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, checksum text NOT NULL)");
    const applied = await appliedMigrations(client);
    verifyMigrationPrefix(applied, expected);
    for (const migration of expected.slice(applied.length)) {
      await client.query(migration.sql);
      await client.query("INSERT INTO schema_migrations VALUES ($1,$2)", [migration.version, migration.checksum]);
    }
  });
}

export async function verifySchema(database: Pool): Promise<void> {
  await verifyMajor(database);
  const expected = await migrationFiles();
  const applied = await appliedMigrations(database);
  verifyMigrationPrefix(applied, expected);
  if (applied.length !== expected.length) throw new Error("Apply the Memory schema migrations first");
}

if (import.meta.main) {
  const schema = process.env.MEMORY_DB_SCHEMA ?? "";
  const database = connectDatabase(process.env.MEMORY_DATABASE_URL ?? "", schema);
  try {
    await migrateDatabase(database, schema);
    process.stdout.write(`Memory migrations 001-${String(migrations.length).padStart(3, "0")} verified\n`);
  } finally {
    await database.end();
  }
}
