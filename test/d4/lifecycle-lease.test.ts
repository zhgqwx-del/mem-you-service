import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { connectDatabase, migrateDatabase } from "../../src/db.ts";
import { openLifecycle } from "../../src/lifecycle-admission.ts";
import { postgresTools } from "./postgres-cold-copy.ts";

test("an interrupted coordinator with an admitted operation must drain before a successor opens", { timeout: 30_000 }, async t => {
  const tools = await postgresTools();
  const root = await mkdtemp(join(tmpdir(), "memory-admission-lease-"));
  const cluster = join(root, "pg"), journal = join(root, "journal");
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(journal, { mode: 0o700 });
  await tools.initialize(cluster);
  const postgres = await tools.start(cluster);
  const database = connectDatabase(postgres.url, "lease_test");
  const admitted = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let old: Awaited<ReturnType<typeof openLifecycle>> | undefined;
  let successor: typeof old;
  let read: Promise<void> | undefined;
  try {
    await migrateDatabase(database, "lease_test");
    old = await openLifecycle(database, journal);
    const { pid } = await old.orderedWorkerCoordinator();
    read = assert.rejects(old.run(async () => {
      admitted.resolve();
      await finish.promise;
      return "discarded before publication";
    }), { code: "LIFECYCLE_RECOVERY_UNAVAILABLE" });
    await admitted.promise;
    const result = await database.query<{ stopped: boolean }>("SELECT pg_terminate_backend($1, 2000) AS stopped", [pid]);
    assert.equal(result.rows[0]?.stopped, true);
    await assert.rejects(openLifecycle(database, journal), { code: "LIFECYCLE_RECOVERY_UNAVAILABLE" });
    finish.resolve();
    await read;
    await old.close();
    successor = await openLifecycle(database, journal);
    assert.equal(await successor.run(async () => "new coordinator"), "new coordinator");
  } finally {
    finish.resolve();
    try {
      await read;
      await old?.close();
      await successor?.close();
    } finally {
      await database.end();
      await postgres.stop();
    }
  }
});
