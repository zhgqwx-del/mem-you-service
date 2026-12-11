import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { rebuildRetrievalIndex } from "../../src/retrieval-index.ts";
import { digest, environment } from "../contract/fixture.ts";
import {
  emptySubject, eraser, issuer, owners, qualityStream, qualitySystem, qualityTenant, reader, sourcesPerOwner, sourceVersions, subject,
} from "./quality-gold.ts";

export async function qualityFixture(t: TestContext, documents: ReturnType<typeof sourceVersions>) {
  const fixture = await environment(t, { lifecycle: true });
  const client = await fixture.database.connect();
  try {
    await client.query("BEGIN");
    await client.query(`CREATE TEMP TABLE quality_owners
      (owner text, read_token text, erase_token text, issuer_token text, import_token text) ON COMMIT DROP`);
    await client.query(`INSERT INTO quality_owners
      SELECT * FROM jsonb_to_recordset($1::jsonb)
      AS x(owner text, read_token text, erase_token text, issuer_token text, import_token text)`, [
      JSON.stringify(owners.map(owner => ({
        owner: owner.id, read_token: digest(reader(owner)), erase_token: digest(eraser(owner)),
        issuer_token: digest(issuer(owner)), import_token: digest(`quality-fixture-importer-${owner.n}`),
      }))),
    ]);
    await client.query(`INSERT INTO grants (token_hash,tenant_id,owner_id,grant_id,agent_id,caller_type,policy_epoch,actions,entities,domains,streams)
      SELECT read_token,$1,owner,'quality-reader','quality-adapter','trusted_adapter',1,
        ARRAY['context.read','evidence.read','operation.read','service.discover'],ARRAY[$2,$3],ARRAY['hydration'],ARRAY[$4]
      FROM quality_owners
      UNION ALL
      SELECT erase_token,$1,owner,'quality-eraser','quality-adapter','trusted_adapter',1,
        ARRAY['memory.erase','operation.read'],ARRAY[$2],ARRAY['hydration'],ARRAY[$4]
      FROM quality_owners
      UNION ALL
      SELECT import_token,$1,owner,'quality-importer','quality-adapter','trusted_importer',1,
        ARRAY['source.write','operation.read'],ARRAY[$2],ARRAY['hydration'],ARRAY[$4]
      FROM quality_owners`, [qualityTenant, subject, emptySubject, qualityStream]);
    await client.query(`INSERT INTO lifecycle_service_clients (token_hash,tenant_id,owner_id,agent_id,actions)
      SELECT issuer_token,$1,owner,'quality-adapter',ARRAY['access.manage'] FROM quality_owners`, [qualityTenant]);
    await client.query(`INSERT INTO external_streams (tenant_id,owner_id,stream_id,system_id,applied_through_seq,highest_received_seq)
      SELECT $1,owner,$2,$3,$4,$4 FROM quality_owners`, [qualityTenant, qualityStream, qualitySystem, sourcesPerOwner + 2]);

    // Set up an already-applied source prefix in batches. All reads and control
    // commands use the real HTTP server with its normal schema and authorization.
    await client.query(`CREATE TEMP TABLE quality_versions (
      owner text, source_id text, version int, active boolean, group_id text, record_id text,
      operation_id text, event_id text, seq int, request_hash text, snapshot_hash text, document jsonb
    ) ON COMMIT DROP`);
    for (let offset = 0; offset < documents.length; offset += 400) {
      await client.query(`INSERT INTO quality_versions SELECT * FROM jsonb_to_recordset($1::jsonb) AS v(
        owner text, source_id text, version int, active boolean, group_id text, record_id text,
        operation_id text, event_id text, seq int, request_hash text, snapshot_hash text, document jsonb
      )`, [JSON.stringify(documents.slice(offset, offset + 400))]);
    }
    await client.query(`INSERT INTO operations
        (operation_id,tenant_id,owner_id,grant_id,entity_id,domains,stream_id,result,write_token,applied_at)
      SELECT operation_id,$1,owner,'quality-importer',$2,ARRAY['hydration'],$3,
        jsonb_build_object('operation_id',operation_id,'status','applied','source_id',source_id,'source_version',version,
          'memory_id',NULL,'memory_version',NULL,'write_token','quality-write-'||operation_id,
          'visibility_generation',nextval('visibility_generation_seq'),'business_record_status','not_asserted','import_outcome','source_applied'),
        'quality-write-'||operation_id,(document->>'recorded_at')::timestamptz
      FROM quality_versions ORDER BY owner,seq`, [qualityTenant, subject, qualityStream]);
    await client.query(`INSERT INTO idempotency_keys
        (tenant_id,owner_id,grant_id,request_route,request_key,request_hash,operation_id)
      SELECT $1,owner,'quality-importer','/v1/sources:upsert',event_id,request_hash,operation_id
      FROM quality_versions`, [qualityTenant]);
    await client.query(`INSERT INTO sources (tenant_id,owner_id,source_id,group_id,entity_id,domains,kind,head_version)
      SELECT $1,owner,source_id,group_id,$2,ARRAY['hydration'],'external_record',version
      FROM quality_versions WHERE active`, [qualityTenant, subject]);
    await client.query(`INSERT INTO source_revisions
        (tenant_id,owner_id,source_id,version,caller_revision_key,request_hash,operation_id,document)
      SELECT $1,owner,source_id,version,NULL,request_hash,operation_id,document FROM quality_versions`, [qualityTenant]);
    await client.query(`INSERT INTO inbox
        (tenant_id,owner_id,stream_id,stream_seq,event_id,request_hash,operation_id,grant_id,policy_epoch,document)
      SELECT $1,owner,$2,seq,event_id,request_hash,operation_id,'quality-importer',1,document
      FROM quality_versions`, [qualityTenant, qualityStream]);
    await client.query(`INSERT INTO external_bindings
        (tenant_id,owner_id,system_id,record_id,stream_id,external_version,snapshot_hash,source_id,source_version)
      SELECT $1,owner,$2,record_id,$3,version::text,snapshot_hash,source_id,version
      FROM quality_versions WHERE active`, [qualityTenant, qualitySystem, qualityStream]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
  const { rows: [counts] } = await fixture.database.query(`SELECT
    (SELECT count(*)::int FROM sources WHERE tenant_id=$1) AS sources,
    (SELECT count(*)::int FROM source_revisions WHERE tenant_id=$1) AS revisions`, [qualityTenant]);
  assert.equal(counts.sources, owners.length * sourcesPerOwner);
  assert.equal(counts.revisions, documents.length);
  const managed = process.env.D4_QUALITY_MANAGED_INDEX === "1";
  if (managed) {
    assert.ok(fixture.ledger);
    const proof = await rebuildRetrievalIndex(fixture.database, fixture.ledger);
    assert.equal(proof.projectedRows, counts.sources);
    console.log("DIANDI-016 managed quality rebuild " + JSON.stringify(proof));
  }
  return fixture.start({ enableRetrievalIndex: managed });
}
