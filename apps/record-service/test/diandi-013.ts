import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { environment, eventually } from "./fixture.ts";
import { alice, bob } from "./issuer.ts";

type Projection = { id: string; sessionId: string; slot: string; sourceId: string; kind: string; value: string };
type Corrected = { id: string; sessionId: string; sourceIds: [string, string, string]; winningSource: string; value: string };
type Command = { kind: "audit-active"; corrected: Corrected; deleted: Projection; unaffected: Projection;
  constraint: Projection; plainSource: string; plainSessionId: string }
  | { kind: "pause-corrections" | "pause-jobs" | "revoke-and-resume" | "audit-closed" }
  | { kind: "resume-corrections" | "audit-pending"; pending: [string, string] };

async function exchange(message: object) {
  assert.ok(process.send, "Run DIANDI-013 from the adjacent Agent worktree");
  const reply = once(process, "message", { signal: AbortSignal.timeout(52_000) });
  process.send(message);
  return (await reply)[0] as Command | "stop";
}

test("DIANDI-013 independently audits source provenance, revision CAS and durable control", { timeout: 175_000 }, async t => {
  const native = JSON.parse(process.env.DIANDI_TEST_NATIVE_JSON ?? "") as NonNullable<Parameters<typeof environment>[4]>;
  assert.ok(native.evidenceToken);
  const fixture = await environment(t, undefined, undefined, undefined, native);
  const scope = [alice.tenant_id, alice.owner_id];
  const headers = { "x-diandi-expected-tenant": alice.tenant_id, "x-diandi-expected-owner": alice.owner_id };
  const audit = fixture.memoryAudit;
  const jobs = async (sourceIds: string[]) => (await audit.query<{ source_id: string; source_version: number; status: string }>(
    `SELECT source_id, source_version::int, status FROM native_chat_derivation_jobs
      WHERE (tenant_id,owner_id)=($1,$2) AND source_id=ANY($3)
      ORDER BY source_id`, [...scope, sourceIds])).rows;
  const revisions = async (id: string) => (await audit.query<{ version: number; source_id: string; source_version: number; document: object; erased: boolean }>(
    `SELECT r.version::int,r.source_id,r.source_version::int,r.document,m.erased FROM memory_revisions r JOIN memories m
      USING (tenant_id,owner_id,memory_id) WHERE (r.tenant_id,r.owner_id,r.memory_id)=($1,$2,$3) ORDER BY r.version`,
    [...scope, id])).rows;
  const slot = async (sessionId: string, name: string) => (await audit.query<{ memory_id: string; memory_kind: string }>(
    `SELECT memory_id,memory_kind FROM native_chat_memory_slots
      WHERE (tenant_id,owner_id,source_system_id,conversation_id,slot)=($1,$2,$3,$4,$5)`,
    [...scope, native.sourceSystemId, sessionId, name])).rows;
  const source = async (id: string) => (await audit.query<{ document: { content?: unknown; lifecycle: string } }>(
    `SELECT document FROM source_revisions WHERE (tenant_id,owner_id,source_id)=($1,$2,$3)`, [...scope, id])).rows;
  const read = (conversationId: string, name: string, version: number, token = native.evidenceToken, expected = headers) =>
    fixture.memory("/v1/native-chat:evidence", token, {
      source_system_id: native.sourceSystemId, conversation_id: conversationId, slot: name, version,
    }, undefined, expected);

  async function assertLiveProjection(expected: Projection) {
    assert.deepEqual(await slot(expected.sessionId, expected.slot), [{ memory_id: expected.id, memory_kind: expected.kind }]);
    const rows = await revisions(expected.id);
    assert.equal(rows.length, 1);
    const [revision] = rows;
    assert.ok(revision);
    assert.equal(revision.source_id, expected.sourceId);
    assert.equal(revision.source_version, 1);
    assert.equal(revision.erased, false);
    assert.deepEqual(await jobs([expected.sourceId]), [{ source_id: expected.sourceId, source_version: 1, status: "applied" }]);
    const reply = await read(expected.sessionId, expected.slot, 1);
    assert.equal(reply.status, 200);
    assert.equal(reply.body.content.structured.data.value, expected.value);
  }

  const prepareCorrections = await exchange({ kind: "ready", url: fixture.memoryUrl });
  if (prepareCorrections === "stop") return;
  assert.equal(prepareCorrections.kind, "pause-corrections");
  await fixture.stopMemory();
  await fixture.restartMemory(0);
  const resume = await exchange({ kind: "corrections-paused" });
  if (resume === "stop") return;
  assert.equal(resume.kind, "resume-corrections");
  const pausedCorrections = await jobs(resume.pending);
  assert.equal(pausedCorrections.length, 2);
  assert.ok(pausedCorrections.every(row => row.status === "pending"));
  await fixture.stopMemory();
  await fixture.restartMemory();
  await eventually(async () => {
    const rows = await jobs(resume.pending);
    return rows.length === 2 && rows.every(row => row.status !== "pending") ? rows : undefined;
  });
  const active = await exchange({ kind: "corrections-applied" });
  if (active === "stop") return;
  assert.equal(active.kind, "audit-active");
  const { corrected, deleted, unaffected, constraint, plainSource, plainSessionId } = active;
  assert.equal(new Set(corrected.sourceIds).size, 3);
  assert.deepEqual(await slot(corrected.sessionId, "reply-style"), [{ memory_id: corrected.id, memory_kind: "explicit_preference" }]);
  const correctionJobs = await eventually(async () => {
    const rows = await jobs(corrected.sourceIds);
    return rows.length === 3 && rows.every(row => row.status !== "pending") ? rows : undefined;
  });
  const expectedApplied = [corrected.sourceIds[0], corrected.winningSource].sort();
  assert.deepEqual(correctionJobs.filter(row => row.status === "applied").map(row => row.source_id).sort(), expectedApplied);
  assert.equal(correctionJobs.filter(row => row.status === "conflict").length, 1);
  const versions = await revisions(corrected.id);
  assert.deepEqual(versions.map(row => [row.version, row.source_id, row.source_version, row.erased]),
    [[1, corrected.sourceIds[0], 1, false], [2, corrected.winningSource, 1, false]]);
  const [superseded] = versions;
  assert.ok(superseded);
  assert.deepEqual(superseded.document, {});
  assert.ok((await source(corrected.sourceIds[0]))[0]?.document.content);
  assert.ok((await source(plainSource))[0]?.document.content);
  assert.deepEqual(await jobs([plainSource]), []);
  assert.deepEqual(await slot(plainSessionId, "model-only"), []);
  const originRows = (await audit.query(`SELECT source_id FROM native_chat_origins
    WHERE (tenant_id,owner_id,source_system_id,conversation_id)=($1,$2,$3,$4)`, [...scope, native.sourceSystemId, plainSessionId])).rows;
  assert.deepEqual(originRows, [{ source_id: plainSource }]);
  for (const projection of [deleted, unaffected, constraint]) await assertLiveProjection(projection);

  const old = await read(corrected.sessionId, "reply-style", 1);
  assert.equal(old.status, 409);
  assert.equal(old.body.error.code, "STALE_REFERENCE");
  assert.equal(JSON.stringify(old.body).includes("简洁"), false);
  const wrongOwner = await read(corrected.sessionId, "reply-style", 2, native.evidenceToken,
    { ...headers, "x-diandi-expected-owner": bob.owner_id });
  assert.equal(wrongOwner.status, 404);
  assert.equal((await read(corrected.sessionId, "reply-style", 2, native.reader)).status, 404);
  const raw = await fixture.memory("/v1/evidence:batchGet", native.evidenceToken,
    { refs: [{ kind: "source", id: corrected.sourceIds[0], version: 1 }], projection: "raw" });
  assert.equal(raw.status, 200);
  assert.deepEqual(raw.body.results, [{ ref: { kind: "source", id: corrected.sourceIds[0], version: 1 }, status: "NOT_FOUND_OR_NOT_VISIBLE" }]);

  const pause = await exchange({ kind: "active-audited" });
  if (pause === "stop") return;
  assert.equal(pause.kind, "pause-jobs");
  await fixture.stopMemory();
  await fixture.restartMemory(0);
  const waiting = await exchange({ kind: "jobs-paused" });
  if (waiting === "stop") return;
  assert.equal(waiting.kind, "audit-pending");
  const waitingJobs = await jobs(waiting.pending);
  assert.equal(waitingJobs.length, 2);
  assert.ok(waitingJobs.every(row => row.status === "pending"));
  assert.ok((await source(waiting.pending[0]))[0]?.document.content);
  assert.ok((await source(waiting.pending[1]))[0]?.document.content);
  const activate = await exchange({ kind: "pending-audited" });
  if (activate === "stop") return;
  assert.equal(activate.kind, "revoke-and-resume");
  const control = await fixture.memory("/v1/native-chat:control", native.controlToken, {
    control_event_id: "diandi-013-revoke",
    source_system_id: native.sourceSystemId,
    conversation_id: corrected.sessionId,
    control_kind: "access_revoked",
    control_generation: 1,
    control_position: "diandi-013-control-1",
  }, "diandi-013-revoke", headers);
  assert.equal(control.status, 200);
  assert.equal(control.body.local_enforced, true);
  await fixture.stopMemory();
  await fixture.restartMemory();
  await eventually(async () => {
    const rows = await jobs(waiting.pending);
    return rows.length === 2 && rows.every(row => row.status === "suppressed") ? rows : undefined;
  });

  const inspected = await exchange({ kind: "controls-applied" });
  if (inspected === "stop") return;
  assert.equal(inspected.kind, "audit-closed");
  assert.deepEqual(await slot(deleted.sessionId, "late-delete"), []);
  assert.deepEqual(await slot(corrected.sessionId, "late-revoke"), []);
  for (const id of [deleted.id, corrected.id]) {
    const rows = await revisions(id);
    assert.ok(rows.length > 0);
    assert.ok(rows.every(row => row.erased));
    for (const row of rows) assert.deepEqual(row.document, {});
  }
  for (const id of [deleted.sourceId, ...corrected.sourceIds, ...waiting.pending]) {
    const rows = await source(id);
    assert.equal(rows.length, 1);
    const [revision] = rows;
    assert.ok(revision);
    assert.equal(revision.document.content, undefined);
  }
  for (const projection of [unaffected, constraint]) await assertLiveProjection(projection);
  process.send!({ kind: "verified" });
});
