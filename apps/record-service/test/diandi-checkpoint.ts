import assert from "node:assert/strict";
import { once } from "node:events";

export function checkpoint(message: { kind: "saved-only" } | { kind: "session"; id: string }) {
  assert.ok(process.send, "Run the three-service test from the Agent task worktree");
  const ack = once(process, "message", { signal: AbortSignal.timeout(5_000) });
  process.send(message);
  return ack.then(([value]) => assert.equal(value, "continue"));
}
