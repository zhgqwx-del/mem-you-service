import assert from "node:assert/strict";
import { test } from "node:test";
import { adapter, environment, otherReader, self, source } from "./fixture.ts";

test("AC-MEM-010 C03 serializes two source-backed memory writers for 100 rounds", { timeout: 45_000 }, async t => {
  const env = await environment(t);
  const service = await env.start();
  const original = source("memory-input-1", "one-input-group", "300");
  const supports = [source("memory-input-2", "one-input-group", "275"), source("memory-input-3", "one-input-group", "310")];
  assert.equal((await service.put(original, "memory-create")).status, 200);
  for (const declared of supports) {
    assert.equal((await service.put(declared, declared.source_id)).status, 200);
  }
  const input = (declared: typeof original) => ({
    content: declared.content, domains: ["hydration"],
    source_refs: [{ source_id: declared.source_id, source_version: 1 }],
  });
  const rememberInput = {
    ...input(original), memory_id: "one-memory", expected_memory_version: 0, about_entity_id: self,
    source_group_id: original.source_group_id, memory_kind: "fact_evidence", authority_kind: "user_reported",
  };
  const remember = () => service.request("/v1/memories:remember", { token: adapter, key: "memory-create", body: rememberInput });
  const created = await remember();
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.memory_version, 1);
  assert.equal((await remember()).body.operation_id, created.body.operation_id);
  const altered = await service.request("/v1/memories:remember", { token: adapter, key: "memory-create",
    body: { ...rememberInput, content: supports[0]!.content } });
  assert.equal(altered.status, 409);
  assert.equal(altered.body.error.code, "IDEMPOTENCY_PAYLOAD_MISMATCH");
  const revise = (version: number, supported: typeof original, key: string, token = adapter) => {
    const replacement = input(supported);
    return service.request("/v1/memories/one-memory:revise", {
      key, token, body: { expected_memory_version: version, revision_kind: "correction", reason_code: "user_correction",
        replacement, supporting_source_refs: replacement.source_refs },
    });
  };
  assert.equal((await revise(1, supports[0]!, "unowned-revise", otherReader)).status, 404);
  for (let version = 1; version <= 100; version++) {
    const keys = [`memory-revise-${version}-left`, `memory-revise-${version}-right`];
    const replies = await Promise.all(supports.map((declared, index) => revise(version, declared, keys[index]!)));
    assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 409]);
    const winner = replies.findIndex(reply => reply.status === 200);
    assert.equal(replies[winner]!.body.memory_version, version + 1);
    assert.equal(replies[1 - winner]!.body.error.code, "VERSION_CONFLICT");
    const replay = await revise(version, supports[winner]!, keys[winner]!);
    assert.equal(replay.body.operation_id, replies[winner]!.body.operation_id);
  }
  const oldReceipt = await service.get(created.body.operation_id, adapter);
  assert.equal(oldReceipt.body.memory_version, 1);
  const revisions = (await env.database.query("SELECT source_id,source_version FROM memory_revisions ORDER BY version")).rows;
  assert.equal(revisions.length, 101);
  assert.equal(revisions[0]!.source_id, original.source_id);
  assert.ok(revisions.slice(1).every(row => supports.some(source => source.source_id === row.source_id) && Number(row.source_version) === 1));
  const correctedSource = await service.put({ ...source(original.source_id, original.source_group_id, "330"),
    expected_source_version: 1, caller_revision_key: "source-correction-2" }, "source-correction-2");
  assert.equal(correctedSource.body.source_version, 2);
  assert.equal((await remember()).body.error.code, "VERSION_CONFLICT");
  assert.equal((await service.get(created.body.operation_id, adapter)).body.memory_version, 1);
});
