import assert from "node:assert/strict";
import { chmod, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

type FixtureOptions = {
  baseUrl: string;
  serviceApiKey: string;
  id: string;
  version: number;
  productUrl: string;
  ownerId: string;
  productToken: string;
};

export async function startRecordH5(t: TestContext, options: FixtureOptions) {
  const origin = new URL(options.baseUrl);
  assert.equal(origin.origin, options.baseUrl);
  assert.equal(origin.hostname, "127.0.0.1");
  assert.equal(origin.protocol, "http:");
  const directory = await realpath(await mkdtemp(join(tmpdir(), "diandi-h5-http-")));
  let server: { url: string; close(): Promise<void> } | undefined;
  t.after(async () => { try { await server?.close(); } finally { await rm(directory, { recursive: true, force: true }); } });
  await chmod(directory, 0o700);
  const chatConfig = join(directory, "chat.json"), recordConfig = join(directory, "record.json");
  await writeFile(chatConfig, JSON.stringify({
    BASE_URL: options.baseUrl, SERVICE_API_KEY: options.serviceApiKey, USER_ID: options.ownerId, AGENT_ID: options.id,
    AGENT_VERSION: String(options.version), MODEL_CALL_ACK: "allow-model-calls-v1", REQUEST_TIMEOUT_MS: "5000", OPERATION_TIMEOUT_MS: "20000",
  }), { mode: 0o600 });
  await writeFile(recordConfig, JSON.stringify({ BASE_URL: options.productUrl, USER_TOKEN: options.productToken }), { mode: 0o600 });
  const entry = new URL("../../../../agent-service/scripts/ops/chat-h5.mjs", import.meta.url);
  const { createChatH5Server } = await import(entry.href);
  const proxy = await createChatH5Server({ configPath: chatConfig, recordConfigPath: recordConfig, port: 0 }) as NonNullable<typeof server>;
  server = proxy;
  const assertPrivate = (text: string) => {
    assert.ok(!text.includes(options.serviceApiKey) && !text.includes(options.productToken), "A server credential reached the browser");
  };

  return {
    url: proxy.url,
    assertPrivate,
    async browser() {
      const response = await fetch(proxy.url + "/api/config", { signal: AbortSignal.timeout(10_000) });
      assert.equal(response.status, 200);
      const text = await response.text();
      assertPrivate(text);
      const config = JSON.parse(text);
      assert.match(config.recordScope, /^[a-f0-9]{64}$/);
      const call = (method: "GET" | "POST", key: string, body?: object, headers?: Record<string, string>) =>
        fetch(proxy.url + "/api/diandi/drinks/" + key, {
          method, headers: { "x-chat-token": config.csrfToken, ...(body ? { "content-type": "application/json" } : {}), ...headers },
          body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000),
        });
      return { call, recordScope: config.recordScope };
    },
    async result(response: Response) {
      assert.equal(response.status, 200);
      const text = await response.text();
      assertPrivate(text);
      return JSON.parse(text);
    },
  };
}
