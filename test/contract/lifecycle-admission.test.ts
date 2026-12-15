import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { test } from "node:test";
import { environment, importer, reader, translate } from "./fixture.ts";

test("a journal-backed request can finish while another request is still uploading", async t => {
  const env = await environment(t, { lifecycle: true });
  const service = await env.start({ interval: 0 });
  const upload = request(service.origin + "/v1/evidence:batchGet", {
    method: "POST",
    headers: { Authorization: `Bearer ${reader}`, Expect: "100-continue", "Content-Length": "20" },
    signal: AbortSignal.timeout(5_000),
  });
  upload.on("error", () => {});
  const continuing = once(upload, "continue");
  upload.flushHeaders();
  try {
    await continuing;
    upload.write("{");
    assert.equal((await service.request("/v1/capabilities")).status, 200);
  } finally {
    upload.destroy();
  }
});

test("an operation wait lets the journal-backed worker apply the missing predecessor", async t => {
  const env = await environment(t, { lifecycle: true });
  const service = await env.start();
  const { events } = await env.product();
  const first = translate(events[0]!);
  const second = translate(events[1]!);
  const queued = await service.put(second, "journal-wait-second", importer);
  assert.equal(queued.status, 202);
  assert.equal(queued.body.status, "accepted");

  const poll = request(`${service.origin}/v1/operations/${queued.body.operation_id}?wait_ms=2500`, {
    headers: { Authorization: `Bearer ${reader}`, Expect: "100-continue" },
    signal: AbortSignal.timeout(5_000),
  });
  poll.on("error", () => {});
  const continuing = once(poll, "continue");
  const response = once(poll, "response");
  void response.catch(() => {});
  poll.end();
  try {
    // The service has dispatched the wait before the missing predecessor is sent.
    await continuing;
    assert.equal((await service.put(first, "journal-wait-first", importer)).status, 202);
    const [receipt] = await response;
    assert.equal(receipt.statusCode, 200);
    receipt.setEncoding("utf8");
    let body = "";
    for await (const chunk of receipt) body += chunk;
    assert.equal(JSON.parse(body).status, "applied");
    assert.equal((await env.water()).seq, second.upstream_change.stream_seq);
  } finally {
    poll.destroy();
  }
});
