import { connectDatabase } from "../../src/db.ts";
import { startMemoryServer } from "../../src/main.ts";
import { fixtureMemoryRoles, fixtureOrderedWorker, placeFixtureMemoryApi } from "../d4/ordered-worker-fixture.ts";

await placeFixtureMemoryApi();
const connectionString = process.env.MEMORY_DATABASE_URL!;
const schema = process.env.MEMORY_DB_SCHEMA!;
const database = connectDatabase(connectionString, schema);
const faultPoint = process.env.MEMORY_FIXTURE_FAULT;
const memory = await startMemoryServer({
  database, port: Number(process.env.MEMORY_FIXTURE_PORT ?? "0"),
  workerIntervalMs: Number(process.env.MEMORY_FIXTURE_INTERVAL ?? "15"),
  controlLedgerDirectory: process.env.MEMORY_CONTROL_LEDGER_DIR,
  retrievalIndex: process.env.MEMORY_ENABLE_RETRIEVAL_INDEX === "1" ? { required: true } : undefined,
  nativeRecoveryDirectory: process.env.MEMORY_NATIVE_RECOVERY_LEDGER_DIR,
  enableNativeChat: process.env.MEMORY_ENABLE_NATIVE_CHAT === "1",
  enableNativeChatDerivation: process.env.MEMORY_ENABLE_NATIVE_CHAT_DERIVATION === "1",
  orderedImportWorker: fixtureOrderedWorker(connectionString, schema),
  ...(faultPoint ? { fault(point) { if (point === faultPoint) process.kill(process.pid, "SIGKILL"); } } : {}),
});
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await memory.close();
  await database.end();
  if (process.connected) process.disconnect?.();
}
process.on("message", message => { if (message === "stop") void stop(); });
process.once("SIGTERM", () => { void stop(); });
try {
  const roles = await fixtureMemoryRoles(memory);
  if (process.send) process.send(roles ? { url: memory.url, ...roles } : memory.url);
  else {
    if (roles) process.stdout.write(`Memory fixture roles ${JSON.stringify(roles)}\n`);
    process.stdout.write(`Memory D1 listening at ${memory.url}\n`);
  }
} catch (error) {
  await stop();
  throw error;
}
