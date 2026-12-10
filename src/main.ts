import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Pool } from "pg";
import { connectDatabase, verifySchema } from "./db.ts";
import { handleMemoryRequest } from "./http.ts";
import { applyNext } from "./import.ts";
import { openLifecycle, type RecoveryAdmission } from "./lifecycle-admission.ts";
import { applyNextNativeChatDerivation } from "./native-chat-derivations.ts";
import { NativeChatRecovery } from "./native-chat-recovery.ts";
import { retrievalGenerationPattern, type RetrievalIndexGate } from "./retrieval-index.ts";
import type { Fault } from "./sources.ts";

export async function startMemoryServer(options: {
  database: Pool; port: number; workerIntervalMs?: number; fault?: Fault; controlLedgerDirectory?: string;
  recovery?: RecoveryAdmission; enableNativeChat?: boolean; enableNativeChatDerivation?: boolean; nativeRecoveryDirectory?: string;
  retrievalIndex?: Omit<RetrievalIndexGate, "recoveryCheckpoint">;
}) {
  if (options.enableNativeChatDerivation && !options.enableNativeChat) {
    throw new Error("Native chat derivation requires native chat and an independent lifecycle control journal.");
  }
  if (options.enableNativeChat && process.env.NODE_ENV === "production") {
    throw new Error("The native chat source experiment is only available in local development.");
  }
  if (options.enableNativeChat && !options.controlLedgerDirectory) {
    throw new Error("Native chat requires an independent lifecycle control journal.");
  }
  await verifySchema(options.database);
  const lifecycle = await openLifecycle(options.database, options.controlLedgerDirectory, options.recovery);
  const nativeRecovery = await lifecycle.run(() => NativeChatRecovery.open(options.database, options.nativeRecoveryDirectory,
    lifecycle.journal?.identity, options.enableNativeChatDerivation === true, options.recovery !== undefined,
    options.recovery?.nativeCheckpointSha256)).catch(async error => {
    await lifecycle.close();
    throw error;
  });
  const retrievalIndex = options.recovery ? { ...options.retrievalIndex,
    recoveryCheckpoint: options.recovery.journalCheckpointSha256 } : options.retrievalIndex;
  const server = createServer((request, response) => {
    void handleMemoryRequest(options.database, request, response, options.fault, lifecycle, options.enableNativeChat,
      options.enableNativeChatDerivation, nativeRecovery, retrievalIndex)
      .catch(() => response.destroy());
  });
  const listening = once(server, "listening");
  server.listen(options.port, "127.0.0.1");
  try { await listening; } catch (error) { await lifecycle.close(); throw error; }
  let applying: Promise<unknown> | undefined;
  let unavailable = false;
  const interval = options.workerIntervalMs ?? 25;
  const worker = interval > 0 ? setInterval(() => {
    if (applying || nativeRecovery?.catchingUp) return;
    applying = lifecycle.run(async () => {
      await applyNext(options.database, options.fault);
      if (options.enableNativeChatDerivation) await applyNextNativeChatDerivation(options.database, options.fault,
        nativeRecovery ? (client, job, status) => nativeRecovery.recordOutcome(client, job, status) : undefined);
    })
      .then(() => { unavailable = false; })
      .catch(() => {
        if (!unavailable) process.stderr.write("Memory worker is temporarily unavailable\n");
        unavailable = true;
      }).finally(() => { applying = undefined; });
  }, interval) : undefined;
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    async close() {
      clearInterval(worker);
      try {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        await applying;
      } finally { await lifecycle.close(); }
    },
  };
}

if (import.meta.main) {
  const database = connectDatabase(process.env.MEMORY_DATABASE_URL ?? "", process.env.MEMORY_DB_SCHEMA ?? "");
  try {
    const port = Number(process.env.MEMORY_PORT ?? 8083);
    if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error("Invalid Memory listen port");
    const recoveryMode = process.env.MEMORY_RECOVERY_MODE;
    const journalCheckpointSha256 = process.env.MEMORY_RECOVERY_JOURNAL_CHECKPOINT_SHA256;
    const nativeCheckpointSha256 = process.env.MEMORY_RECOVERY_NATIVE_CHECKPOINT_SHA256;
    const nativeChat = process.env.MEMORY_ENABLE_NATIVE_CHAT;
    const nativeChatDerivation = process.env.MEMORY_ENABLE_NATIVE_CHAT_DERIVATION;
    const nativeRecoveryDirectory = process.env.MEMORY_NATIVE_RECOVERY_LEDGER_DIR;
    const enableRetrievalIndex = process.env.MEMORY_ENABLE_RETRIEVAL_INDEX;
    const expectedGeneration = process.env.MEMORY_RECOVERY_RETRIEVAL_GENERATION;
    if (enableRetrievalIndex !== undefined && enableRetrievalIndex !== "1") {
      throw new Error("Enable the managed retrieval index explicitly with MEMORY_ENABLE_RETRIEVAL_INDEX=1");
    }
    if (expectedGeneration !== undefined && (recoveryMode !== "1" || !retrievalGenerationPattern.test(expectedGeneration))) {
      throw new Error("Set a verified retrieval generation only in explicit recovery mode");
    }
    if (nativeChat !== undefined && nativeChat !== "1") throw new Error("Enable native chat explicitly with MEMORY_ENABLE_NATIVE_CHAT=1");
    if (nativeChatDerivation !== undefined && nativeChatDerivation !== "1") {
      throw new Error("Enable native chat derivation explicitly with MEMORY_ENABLE_NATIVE_CHAT_DERIVATION=1");
    }
    if (nativeChatDerivation === "1" && !nativeRecoveryDirectory) throw new Error("Native chat derivation requires its recovery ledger.");
    if ((recoveryMode !== undefined && recoveryMode !== "1")
      || ((journalCheckpointSha256 !== undefined || nativeCheckpointSha256 !== undefined) && recoveryMode !== "1")) {
      throw new Error("Set both the explicit recovery mode and its independent journal checkpoint");
    }
    const memory = await startMemoryServer({ database, port, controlLedgerDirectory: process.env.MEMORY_CONTROL_LEDGER_DIR,
      nativeRecoveryDirectory, retrievalIndex: { required: enableRetrievalIndex === "1", expectedGeneration },
      recovery: recoveryMode === "1" ? { journalCheckpointSha256, nativeCheckpointSha256 } : undefined, enableNativeChat: nativeChat === "1",
      enableNativeChatDerivation: nativeChatDerivation === "1" });
    process.stdout.write(`Memory D1 listening at ${memory.url}\n`);
    let stopped = false;
    function close() {
      if (stopped) return;
      stopped = true;
      void memory.close().finally(() => database.end()).catch(() => { process.exitCode = 1; });
    }
    process.once("SIGTERM", close);
    process.once("SIGINT", close);
  } catch {
    await database.end();
    process.stderr.write("Memory startup failed. Verify PostgreSQL 17, the listen port, the schema, and any required control journal checkpoint.\n");
    process.exitCode = 1;
  }
}
