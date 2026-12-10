import { connectDatabase } from "../../src/db.ts";
import { startMemoryServer } from "../../src/main.ts";

const database = connectDatabase(process.env.MEMORY_DATABASE_URL!, process.env.MEMORY_DB_SCHEMA!);
const memory = await startMemoryServer({
  database, port: Number(process.env.MEMORY_FIXTURE_PORT ?? "0"),
  workerIntervalMs: Number(process.env.MEMORY_FIXTURE_INTERVAL ?? "15"),
  controlLedgerDirectory: process.env.MEMORY_CONTROL_LEDGER_DIR,
  retrievalIndex: process.env.MEMORY_ENABLE_RETRIEVAL_INDEX === "1" ? { required: true } : undefined,
  nativeRecoveryDirectory: process.env.MEMORY_NATIVE_RECOVERY_LEDGER_DIR,
  enableNativeChat: process.env.MEMORY_ENABLE_NATIVE_CHAT === "1",
  enableNativeChatDerivation: process.env.MEMORY_ENABLE_NATIVE_CHAT_DERIVATION === "1",
  fault(point) {
    if (point === process.env.MEMORY_FIXTURE_FAULT) process.kill(process.pid, "SIGKILL");
  },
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
if (process.send) process.send(memory.url);
else process.stdout.write(`Memory D1 listening at ${memory.url}\n`);
