import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { rebuildRetrievalIndex } from "../../src/retrieval-index.ts";
import { digest, environment } from "./fixture.ts";

const tenant = "fixture-tenant";
type Account = { ownerId: string; entityId: string; stream: string; token: string; cleanupToken: string;
  importer: string; eraser: string; controller: string; grantId: string };

test("Provision the DIANDI-019 Memory peer", { timeout: 345_000 }, async t => {
  assert.ok(process.send);
  const { agentId, accounts } = JSON.parse(process.env.DIANDI_019_MEMORY_ACCOUNTS ?? "") as {
    agentId: string; accounts: Account[];
  };
  assert.match(agentId, /^agt_[a-zA-Z0-9-]+$/);
  assert.ok(accounts.length > 0 && accounts.length <= 304);
  const fixture = await environment(t, { lifecycle: true });
  const connection = await fixture.database.connect();
  try {
    await connection.query("BEGIN");
    for (const account of accounts) {
      await connection.query(`INSERT INTO external_streams
        (tenant_id,owner_id,stream_id,system_id,applied_through_seq,highest_received_seq)
        VALUES ($1,$2,$3,'diandi-019-records',0,0)`, [tenant, account.ownerId, account.stream]);
      for (const [token, grantId, caller, actions] of [
        [account.token, account.grantId, "trusted_adapter", ["context.read", "consumer.manage"]],
        [account.importer, account.ownerId + "-import", "trusted_importer", ["source.write", "operation.read", "evidence.read"]],
        [account.eraser, account.ownerId + "-erase", "trusted_adapter", ["memory.erase", "operation.read"]],
      ] as const) {
        await connection.query(`INSERT INTO grants (token_hash,tenant_id,owner_id,grant_id,agent_id,
          caller_type,policy_epoch,actions,entities,domains,streams)
          VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8,ARRAY['hydration'],$9)`,
        [digest(token), tenant, account.ownerId, grantId, agentId, caller, actions, [account.entityId], [account.stream]]);
      }
      for (const [token, actions] of [
        [account.cleanupToken, ["changes.read", "consumer.ack"]],
        [account.controller, ["access.manage"]],
      ] as const) {
        await connection.query(`INSERT INTO lifecycle_service_clients (token_hash,tenant_id,owner_id,agent_id,actions)
          VALUES ($1,$2,$3,$4,$5)`, [digest(token), tenant, account.ownerId, agentId, actions]);
      }
    }
    await connection.query("COMMIT");
  } catch (error) {
    await connection.query("ROLLBACK");
    throw error;
  } finally {
    connection.release();
  }
  assert.ok(fixture.ledger);
  const generation = await rebuildRetrievalIndex(fixture.database, fixture.ledger);
  const memory = await fixture.start({ enableRetrievalIndex: true });
  const stopping = once(process, "message");
  process.send({ url: memory.origin, generationId: generation.generationId });
  assert.equal((await stopping)[0], "stop");
  process.disconnect?.();
});
