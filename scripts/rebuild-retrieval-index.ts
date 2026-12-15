import { connectDatabase } from "../src/db.ts";
import { rebuildRetrievalIndex } from "../src/retrieval-index.ts";

const mode = process.env.MEMORY_RECOVERY_MODE;
const checkpoint = process.env.MEMORY_RECOVERY_JOURNAL_CHECKPOINT_SHA256;
const recovery = mode === "1" ? { journalCheckpointSha256: checkpoint } : undefined;

try {
  if ((mode !== undefined && mode !== "1") || (checkpoint !== undefined && !recovery)) {
    throw new Error("Pass the control checkpoint only in explicit recovery mode.");
  }
  const database = connectDatabase(process.env.MEMORY_DATABASE_URL ?? "", process.env.MEMORY_DB_SCHEMA ?? "");
  try {
    const proof = await rebuildRetrievalIndex(database, process.env.MEMORY_CONTROL_LEDGER_DIR ?? "", recovery);
    console.log(JSON.stringify(proof));
  } finally { await database.end(); }
} catch {
  process.stderr.write("Retrieval rebuild did not finish. Verify exclusive ownership, the schema and independent control proof.\n");
  process.exitCode = 1;
}
