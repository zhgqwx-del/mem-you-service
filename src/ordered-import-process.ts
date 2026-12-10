import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connectDatabase, verifySchema } from "./db.ts";
import { applyNext } from "./import.ts";
import type { LifecycleAdmission } from "./lifecycle-admission.ts";
import type { CoordinatorIdentity } from "./ordered-import-fence.ts";

export type OrderedImportWorkerOptions = {
  connectionString: string;
  schema: string;
  placeWorker?: (pid: number) => void | Promise<void>;
  onReady?: (pid: number) => void;
};

type WorkerInit = { connectionString: string; schema: string; coordinator: CoordinatorIdentity };
type Worker = {
  child: ChildProcess;
  closed: Promise<void>;
  startup: PromiseWithResolvers<void>;
  ready: boolean;
  reply?: PromiseWithResolvers<void>;
};

const startupFailure = () => new Error("Memory ordered import worker did not become ready");

async function terminate(worker: Worker): Promise<void> {
  if (worker.child.exitCode === null && worker.child.signalCode === null) worker.child.kill("SIGKILL");
  await Promise.race([worker.closed, delay(1_000, undefined, { ref: false }).then(() => {
    throw new Error("Ordered import worker did not exit");
  })]);
}

export function startOrderedImportProcess(
  options: OrderedImportWorkerOptions, coordinator: CoordinatorIdentity, lifecycle: LifecycleAdmission,
) {
  let current: Worker | undefined;
  let closed = false;
  let nextLaunch = 0;

  function launch(): Worker {
    const child = fork(fileURLToPath(import.meta.url), [], {
      execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, TZ: process.env.TZ },
    });
    const startup = Promise.withResolvers<void>();
    const worker: Worker = { child, startup, ready: false, closed: new Promise(resolve => child.once("close", () => resolve())) };
    // Restarts are supervised by the API interval, which observes the absence of a ready worker.
    void startup.promise.catch(() => {});
    current = worker;
    const stopStartup = () => {
      startup.reject(startupFailure());
      child.kill("SIGKILL");
    };
    const startupDeadline = setTimeout(stopStartup, 4_000);
    child.on("error", () => {
      startup.reject(startupFailure());
      worker.reply?.reject(new Error("Ordered import worker IPC failed"));
    });
    void worker.closed.then(() => {
      clearTimeout(startupDeadline);
      startup.reject(startupFailure());
      worker.reply?.reject(new Error("Ordered import worker exited"));
      if (current === worker) {
        current = undefined;
        nextLaunch = performance.now() + 250;
      }
    });
    child.on("message", (message) => {
      if (closed || current !== worker) return;
      if (message === "ready" && !worker.ready && child.pid !== undefined) {
        clearTimeout(startupDeadline);
        try {
          options.onReady?.(child.pid);
          worker.ready = true;
          startup.resolve();
        } catch {
          stopStartup();
        }
      } else if (message === "applied" || message === "idle") worker.reply?.resolve();
      else worker.reply?.reject(new Error("Ordered import worker could not apply"));
    });
    child.once("spawn", () => {
      void (async () => {
        if (child.pid === undefined) throw new Error("Ordered import worker has no process identity");
        await options.placeWorker?.(child.pid);
        if (closed || current !== worker || !child.connected) return;
        const initialization: WorkerInit = { connectionString: options.connectionString, schema: options.schema, coordinator };
        child.send(initialization, (error) => { if (error) stopStartup(); });
      })().catch(stopStartup);
    });
    return worker;
  }

  return {
    async start(): Promise<void> {
      await launch().startup.promise;
    },
    maintain(): void {
      if (current || closed || performance.now() < nextLaunch) return;
      try { launch(); }
      catch { nextLaunch = performance.now() + 250; }
    },
    pid: () => current?.ready ? current.child.pid : undefined,
    async apply(): Promise<boolean> {
      const worker = current;
      if (closed || !worker?.ready || !worker.child.connected) return false;
      const reply = Promise.withResolvers<void>();
      worker.reply = reply;
      const deadline = setTimeout(() => reply.reject(new Error("Ordered import worker did not reply")), 1_000);
      try {
        worker.child.send("apply", (error) => { if (error) reply.reject(error); });
        await reply.promise;
        return true;
      } catch (error) {
        try {
          await terminate(worker);
          await lifecycle.drainOrderedWorker();
        } catch (failure) {
          lifecycle.withdrawOrderedWorkerAdmission();
          closed = true;
          throw failure;
        }
        throw error;
      } finally {
        clearTimeout(deadline);
        delete worker.reply;
      }
    },
    async close(): Promise<void> {
      closed = true;
      if (!current) return;
      try {
        await terminate(current);
        await lifecycle.drainOrderedWorker();
      } catch (error) {
        lifecycle.withdrawOrderedWorkerAdmission();
        throw error;
      }
    },
  };
}

function parseInitialization(value: unknown): WorkerInit {
  const input = value as Partial<WorkerInit> | undefined;
  if (!input || typeof input.connectionString !== "string" || typeof input.schema !== "string"
    || !Number.isSafeInteger(input.coordinator?.pid) || typeof input.coordinator?.startedAt !== "string"
    || !/^\d+(\.\d+)?$/.test(input.coordinator.startedAt)) {
    throw new Error("Invalid ordered import worker initialization");
  }
  return { connectionString: input.connectionString, schema: input.schema, coordinator: input.coordinator };
}

if (import.meta.main) {
  if (!process.send) process.exit(1);
  // Only the coordinator's live IPC connection can grant work. The transaction fence also covers abrupt exits.
  process.once("disconnect", () => process.exit(0));
  const [message] = await once(process, "message");
  const { connectionString, schema, coordinator } = parseInitialization(message);
  const database = connectDatabase(connectionString, schema);
  await verifySchema(database);
  let applying = false;
  process.on("message", async (request: unknown) => {
    if (request !== "apply" || applying) process.exit(1);
    applying = true;
    let result: "applied" | "idle" | "unavailable";
    try {
      result = await applyNext(database, undefined, coordinator) ? "applied" : "idle";
    } catch {
      result = "unavailable";
    } finally {
      applying = false;
    }
    process.send?.(result, (error) => { if (error) process.exit(1); });
  });
  process.send("ready", (error) => { if (error) process.exit(1); });
}
