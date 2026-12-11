import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import type { OrderedImportWorkerOptions } from "../../src/ordered-import-process.ts";
import { observeRole, placeRole } from "./process-limits.ts";

const splitWorker = process.env.MEMORY_FIXTURE_ORDERED_WORKER === "process";

export async function placeFixtureMemoryApi() {
  const api = process.env.D4_API_CGROUP;
  const worker = process.env.D4_WORKER_CGROUP;
  assert.equal(Boolean(api), Boolean(worker), "Provide both Memory role cgroups");
  if (!api) return;
  assert.ok(splitWorker, "Memory role cgroups require the split worker");
  await placeRole("D4_API_CGROUP", process.pid);
  await observeRole("D4_API_CGROUP", process.pid);
}

export function fixtureOrderedWorker(connectionString: string, schema: string): OrderedImportWorkerOptions | undefined {
  if (!splitWorker) return;
  return { connectionString, schema, placeWorker: (pid) => placeRole("D4_WORKER_CGROUP", pid) };
}

export async function assertFixtureMemoryRoles(apiPid: number, workerPid: number) {
  assert.notEqual(apiPid, workerPid);
  const [apiLimits, workerLimits] = await Promise.all([
    observeRole("D4_API_CGROUP", apiPid), observeRole("D4_WORKER_CGROUP", workerPid),
  ]);
  return { apiPid, workerPid, apiLimits, workerLimits };
}

export async function fixtureMemoryRoles(memory: { orderedImportWorkerPid(): number | undefined }) {
  if (!splitWorker) return;
  const deadline = performance.now() + 6_000;
  do {
    const pid = memory.orderedImportWorkerPid();
    if (pid !== undefined) return assertFixtureMemoryRoles(process.pid, pid);
    await delay(20);
  } while (performance.now() < deadline);
  throw new Error("Test ordered worker did not become ready");
}
