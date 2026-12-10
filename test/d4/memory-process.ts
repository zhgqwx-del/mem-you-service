import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { observeRole } from "./process-limits.ts";

type Recovery = { journalCheckpointSha256: string; generationId: string };
type Options = { databaseUrl: string; schema: string; ledger: string; managedIndex: boolean; recovery?: Recovery; workerIntervalMs?: number };

export async function launchMemoryProcess(options: Options) {
  const entry = fileURLToPath(new URL("./memory-child.ts", import.meta.url));
  const { recovery } = options;
  const child = spawn(process.execPath, [entry], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, TZ: "UTC", NODE_ENV: "test",
      D4_API_CGROUP: process.env.D4_API_CGROUP, D4_WORKER_CGROUP: process.env.D4_WORKER_CGROUP,
      MEMORY_DATABASE_URL: options.databaseUrl, MEMORY_DB_SCHEMA: options.schema, MEMORY_PORT: "0",
      MEMORY_CONTROL_LEDGER_DIR: options.ledger, MEMORY_ORDERED_IMPORT_WORKER: "process",
      ...(options.workerIntervalMs === undefined ? {} : { D4_FIXTURE_WORKER_INTERVAL_MS: String(options.workerIntervalMs) }),
      ...(options.managedIndex ? { MEMORY_ENABLE_RETRIEVAL_INDEX: "1" } : {}),
      ...(recovery ? {
        MEMORY_RECOVERY_MODE: "1", MEMORY_RECOVERY_JOURNAL_CHECKPOINT_SHA256: recovery.journalCheckpointSha256,
        MEMORY_RECOVERY_RETRIEVAL_GENERATION: recovery.generationId,
      } : {}),
    },
  });
  const ready = Promise.withResolvers<string>();
  let stdout = "", stderr = "";
  const workers = new Set<number>();
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout = (stdout + chunk).slice(-4096);
    const found = stdout.match(/^Memory D1 listening at (http:\/\/127\.0\.0\.1:\d+)$/m);
    if (found) ready.resolve(found[1]!);
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-4096);
    for (const match of stderr.matchAll(/^Memory ordered import worker PID: (\d+)$/gm)) workers.add(Number(match[1]));
  });
  child.once("error", ready.reject);
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => {
    child.once("close", (code, signal) => {
      resolve({ code, signal });
      ready.reject(new Error(`Memory exited before listening (${code}). ${stderr}`));
    });
  });
  let stopping: Promise<number | null> | undefined;
  function stop() {
    stopping ??= (async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 8_000).unref();
      try { return (await closed).code; }
      finally { clearTimeout(timer); }
    })();
    return stopping;
  }
  async function waitForWorker(replacedPid?: number) {
    const deadline = performance.now() + 10_000;
    while (child.exitCode === null && child.signalCode === null && performance.now() < deadline) {
      const pid = [...workers].at(-1);
      if (pid && pid !== replacedPid) {
        assert.ok(Number.isSafeInteger(pid) && pid > 1 && pid !== child.pid && pid !== process.pid);
        return pid;
      }
      await delay(20);
    }
    assert.fail(`Separated ordered import worker did not become ready. ${stderr}`);
  }
  const timer = setTimeout(() => ready.reject(new Error("Memory did not open its loopback listener")), 30_000);
  try {
    const url = await ready.promise;
    const pid = child.pid;
    assert.ok(pid);
    const workerPid = await waitForWorker();
    const [api, worker] = await Promise.all([observeRole("D4_API_CGROUP", pid), observeRole("D4_WORKER_CGROUP", workerPid)]);
    return {
      url, pid, stop, waitForWorker, limits: { api, worker }, observedWorkerPids: () => [...workers],
      async crash() {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        assert.equal((await closed).signal, "SIGKILL");
      },
    };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
