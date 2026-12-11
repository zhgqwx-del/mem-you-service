import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, cp, mkdir, readdir, readFile, realpath } from "node:fs/promises";
import { createServer } from "node:net";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { connectDatabase } from "../../src/db.ts";
import { observeRole, roleCgroup } from "./process-limits.ts";

const run = promisify(execFile);

export async function postgresTools() {
  const directory = process.env.D4_POSTGRES_BIN;
  assert.ok(directory && isAbsolute(directory), "Set D4_POSTGRES_BIN to the absolute PostgreSQL 17 bin directory");
  const binary = await realpath(directory);
  const { stdout } = await run(join(binary, "postgres"), ["--version"], { timeout: 4_000 });
  assert.match(stdout, /^postgres \(PostgreSQL\) 17\./);
  return {
    version: stdout.trim(),
    async initialize(data: string) {
      await run(join(binary, "initdb"), ["--pgdata", data, "--username", "postgres", "--auth", "trust", "--locale", "C", "--encoding", "UTF8"],
        { timeout: 25_000 });
    },
    async start(data: string) {
      return startPostgres(binary, data);
    },
  };
}

async function unusedPort() {
  const probe = createServer();
  await new Promise<void>((done, failed) => {
    probe.once("error", failed);
    probe.listen(0, "127.0.0.1", done);
  });
  const info = probe.address();
  await new Promise<void>((done, failed) => probe.close(error => error ? failed(error) : done()));
  assert.ok(info && typeof info === "object");
  return info.port;
}

async function startPostgres(binary: string, data: string) {
  const directory = await realpath(data);
  const port = await unusedPort();
  const executable = join(binary, "postgres");
  const args = ["-D", directory, "-h", "127.0.0.1", "-p", String(port), "-c", "unix_socket_directories="];
  const cgroup = await roleCgroup("D4_POSTGRES_CGROUP");
  const child = spawn(cgroup ? "/bin/sh" : executable, cgroup ?
    ["-c", 'printf "%s" "$$" > "$1/cgroup.procs" || exit 1; shift; exec "$@"', "d4-postgres", cgroup, executable, ...args]
    : args, { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  let spawnError: Error | undefined;
  child.once("error", (error) => { spawnError = error; });
  child.stderr.setEncoding("utf8").on("data", (text: string) => { stderr = (stderr + text).slice(-2000); });
  const closed = new Promise<number | null>((done) => child.once("close", done));
  let stopPromise: Promise<void> | undefined;
  function stop() {
    stopPromise ??= (async () => {
      if (child.exitCode === null && child.signalCode === null && !spawnError) child.kill("SIGINT");
      const timer = setTimeout(() => child.kill("SIGKILL"), 8_000).unref();
      try {
        const exitCode = await closed;
        assert.equal(exitCode, 0, "PostgreSQL did not complete an orderly checkpoint and stop");
        await assert.rejects(access(join(directory, "postmaster.pid")), { code: "ENOENT" });
      } finally { clearTimeout(timer); }
    })();
    return stopPromise;
  }
  const url = `postgresql://postgres@127.0.0.1:${port}/postgres`;
  const probe = connectDatabase(url, "public");
  try {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && child.exitCode === null && child.signalCode === null && !spawnError) {
      const ready = await probe.query<{ directory: string; version: string }>(`SELECT
        current_setting('data_directory') AS directory, current_setting('server_version_num') AS version`).catch(() => undefined);
      if (ready) {
        assert.equal(ready.rows[0]?.directory, directory, "The connection is not the owned PostgreSQL fixture");
        assert.equal(Math.floor(Number(ready.rows[0]?.version) / 10_000), 17);
        assert.ok(child.pid);
        const limits = await observeRole("D4_POSTGRES_CGROUP", child.pid);
        return { url, pid: child.pid, limits, stop };
      }
      await delay(40);
    }
    throw new Error("The disposable PostgreSQL instance did not become ready. " + stderr, { cause: spawnError });
  } catch (error) {
    await stop().catch(() => {});
    throw error;
  } finally { await probe.end(); }
}

export async function copyColdCluster(from: string, to: string) {
  await assert.rejects(access(join(from, "postmaster.pid")), { code: "ENOENT" }, "Copy requires a fully stopped PostgreSQL instance");
  await mkdir(to, { mode: 0o700 });
  await cp(from, to, { recursive: true, preserveTimestamps: true });
}

export async function clusterManifest(root: string) {
  let files = 0;
  let bytes = 0;
  const digest = createHash("sha256");
  async function visit(relative: string) {
    const contents = await readdir(join(root, relative), { withFileTypes: true });
    for (const entry of contents.sort((a, b) => a.name.localeCompare(b.name, "en"))) {
      const path = relative ? join(relative, entry.name) : entry.name;
      if (entry.isDirectory()) {
        await visit(path);
      } else {
        assert.ok(entry.isFile(), "Only files in the isolated initialized cluster may be backed up");
        const data = await readFile(join(root, path));
        files++;
        bytes += data.byteLength;
        digest.update(path).update("\0").update(createHash("sha256").update(data).digest()).update("\0");
      }
    }
  }
  await visit("");
  return { files, bytes, sha256: digest.digest("hex") };
}
