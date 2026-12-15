import assert from "node:assert/strict";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";

const root = "/sys/fs/cgroup";
export const roleVariables = ["D4_API_CGROUP", "D4_POSTGRES_CGROUP", "D4_WORKER_CGROUP"] as const;
export type Role = typeof roleVariables[number];

export async function roleCgroup(role: Role) {
  const requested = process.env[role];
  if (!requested) return;
  assert.equal(process.platform, "linux", `Apply ${role} only in a Linux cgroup v2 guest`);
  assert.ok(isAbsolute(requested));
  const path = await realpath(requested);
  assert.ok(path.startsWith(root + "/"), `Use a dedicated cgroup below ${root}`);
  return path;
}

export async function placeRole(role: Role, pid: number) {
  const path = await roleCgroup(role);
  if (path) await writeFile(join(path, "cgroup.procs"), String(pid));
}

export async function observeRole(role: Role, pid: number) {
  const path = await roleCgroup(role);
  if (!path) return;
  const [membership, cpuMax, memoryMax, cpuSet] = await Promise.all([
    readFile(`/proc/${pid}/cgroup`, "utf8"), readFile(join(path, "cpu.max"), "utf8"),
    readFile(join(path, "memory.max"), "utf8"), readFile(join(path, "cpuset.cpus.effective"), "utf8"),
  ]);
  const group = "/" + relative(root, path);
  assert.ok(membership.split("\n").includes(`0::${group}`), `${role} PID ${pid} did not enter ${group}`);
  const [quota, period] = cpuMax.trim().split(/\s+/).map(Number);
  const cpuCount = quota! / period!;
  const memoryGiB = Number(memoryMax.trim()) / 2 ** 30;
  const expected = { D4_API_CGROUP: [4, 8], D4_POSTGRES_CGROUP: [4, 16], D4_WORKER_CGROUP: [2, 4] }[role];
  assert.deepEqual([cpuCount, memoryGiB], expected, `${role} must match its P0 CPU and memory quota`);
  return { group, cpuMax: cpuMax.trim(), memoryMax: memoryMax.trim(), cpuSet: cpuSet.trim(), cpuCount, memoryGiB };
}

export function assertRoleConfiguration() {
  const enabled = roleVariables.filter(role => process.env[role]);
  assert.ok(enabled.length === 0 || enabled.length === roleVariables.length, "Provide all three P0 role cgroups or leave all unset");
}
