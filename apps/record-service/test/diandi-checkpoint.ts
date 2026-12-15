import assert from "node:assert/strict";
import { once } from "node:events";

export function checkpoint<Message extends { kind: string }>(message: Message, timeoutMs = 5_000) {
  assert.ok(process.send, "Run the three-service test from the Agent task worktree");
  const ack = once(process, "message", { signal: AbortSignal.timeout(timeoutMs) });
  process.send(message);
  return ack.then(([value]) => assert.equal(value, "continue"));
}
