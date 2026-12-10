import { connectDatabase } from "../../src/db.ts";
import { startMemoryServer } from "../../src/main.ts";
import { placeRole } from "./process-limits.ts";

const connectionString = process.env.MEMORY_DATABASE_URL!;
const schema = process.env.MEMORY_DB_SCHEMA!;
const database = connectDatabase(connectionString, schema);
try {
  await placeRole("D4_API_CGROUP", process.pid);
  const generationId = process.env.MEMORY_RECOVERY_RETRIEVAL_GENERATION;
  const recovery = process.env.MEMORY_RECOVERY_MODE === "1" ? {
    journalCheckpointSha256: process.env.MEMORY_RECOVERY_JOURNAL_CHECKPOINT_SHA256,
  } : undefined;
  const memory = await startMemoryServer({
    database, port: 0, controlLedgerDirectory: process.env.MEMORY_CONTROL_LEDGER_DIR,
    workerIntervalMs: process.env.D4_FIXTURE_WORKER_INTERVAL_MS === undefined ? undefined : Number(process.env.D4_FIXTURE_WORKER_INTERVAL_MS),
    retrievalIndex: { required: process.env.MEMORY_ENABLE_RETRIEVAL_INDEX === "1", expectedGeneration: generationId },
    recovery,
    orderedImportWorker: {
      connectionString, schema,
      placeWorker: pid => placeRole("D4_WORKER_CGROUP", pid),
      onReady: pid => process.stderr.write(`Memory ordered import worker PID: ${pid}\n`),
    },
  });
  process.stdout.write(`Memory D1 listening at ${memory.url}\n`);
  let stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    void memory.close().finally(() => database.end()).catch(() => { process.exitCode = 1; });
  }
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
} catch (error) {
  await database.end();
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string"
    && /^[A-Z0-9_]+$/.test(error.code) ? ` (${error.code})` : "";
  process.stderr.write(`Memory startup failed. ${error instanceof Error ? error.name : "unknown error"}${code}\n`);
  process.exitCode = 1;
}
