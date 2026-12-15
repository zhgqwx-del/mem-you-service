import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { transaction } from "../../src/db.ts";

export const tenant = "capacity-tenant";
export const agent = "capacity-agent";
export const externalSystem = "capacity-records";
export const hydration = "hydration";
export const seed = 20_261_027;

export const owners = Array.from({ length: 102 }, (_, index) => {
  const suffix = String(index + 1).padStart(3, "0");
  return {
    id: "owner-" + suffix, entity: "person-" + suffix, stream: "records-" + suffix,
    pool: index < 95 ? "warm" : index < 100 ? "reserved" : "heavy",
    count: index < 100 ? 1_000 : 10_000,
    // Synthetic credentials exist only in this disposable schema and process.
    reader: randomUUID(), writer: randomUUID(), importer: randomUUID(), eraser: randomUUID(), cleanup: randomUUID(),
  };
});
export type Owner = (typeof owners)[number];

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export const sourceId = (owner: Owner, ordinal: number) => owner.id + "-source-" + ordinal;
export const anchorId = (owner: Owner) => sourceId(owner, 0);

export async function preload(database: Pool) {
  await transaction(database, async client => {
    for (const owner of owners) {
      for (const [kind, token, actions] of [
        ["reader", owner.reader, ["context.read", "consumer.manage"]],
        ["writer", owner.writer, ["source.write", "operation.read"]],
        ["importer", owner.importer, ["source.write", "operation.read"]],
        ["eraser", owner.eraser, ["memory.erase", "operation.read"]],
      ] as const) {
        await client.query(`INSERT INTO grants (token_hash,tenant_id,owner_id,grant_id,agent_id,caller_type,
          policy_epoch,actions,entities,domains,streams) VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8,$9,$10)`,
        [hash(token), tenant, owner.id, owner.id + "-" + kind, agent,
          kind === "importer" ? "trusted_importer" : "trusted_adapter", actions, [owner.entity], [hydration], [owner.stream]]);
      }
      await client.query(`INSERT INTO lifecycle_service_clients (token_hash,tenant_id,owner_id,agent_id,actions)
        VALUES ($1,$2,$3,$4,ARRAY['changes.read','consumer.ack'])`, [hash(owner.cleanup), tenant, owner.id, agent]);
      await client.query(`INSERT INTO external_streams (tenant_id,owner_id,stream_id,system_id,applied_through_seq,highest_received_seq)
        VALUES ($1,$2,$3,$4,$5,$5)`, [tenant, owner.id, owner.stream, externalSystem, owner.count - 1]);
    }
    await client.query(`CREATE TEMP TABLE cap_sources ON COMMIT DROP AS
      WITH staged AS (
        SELECT $1::text AS tenant_id, streams.owner_id, streams.stream_id,
          'person-' || right(streams.owner_id, 3) AS entity_id, ordinal,
          streams.owner_id || '-source-' || ordinal AS source_id,
          streams.owner_id || '-seed-op-' || ordinal AS operation_id,
          streams.owner_id || '-seed-event-' || ordinal AS event_id,
          CASE WHEN ordinal=0 THEN 'user_input' ELSE 'external_record' END AS kind,
          '2026-01-01 00:00:00+00'::timestamptz + ordinal*'1 minute'::interval AS occurred_at,
          row_number() OVER (ORDER BY streams.owner_id, ordinal) AS generation
        FROM external_streams streams CROSS JOIN LATERAL generate_series(0,streams.applied_through_seq) AS ordinal
      )
      SELECT *, encode(sha256(convert_to(operation_id,'UTF8')),'hex') AS request_hash,
        jsonb_build_object(
          'source_id',source_id,'source_group_id',source_id,'about_entity_id',entity_id,'source_kind',kind,
          'mode',CASE WHEN ordinal=0 THEN 'sync' ELSE 'ordered_import' END,
          'authority_kind',CASE WHEN ordinal=0 THEN 'user_reported' ELSE 'external_committed' END,
          'lifecycle','active','domains',ARRAY['hydration'],'timezone','UTC','recorded_at',occurred_at,
          'occurred',jsonb_build_object('occurred_from',occurred_at,'time_precision','minute','timezone','UTC',
            'basis',CASE WHEN ordinal=0 THEN 'user_explicit' ELSE 'external_record' END),
          'content',jsonb_build_object(
            'text',repeat('合成饮水记录用于本机容量验证。',4+(ordinal%10)::int),
            'structured',jsonb_build_object('schema_id','hydration.beverage','schema_version',1,
              'data',jsonb_build_object('value',(125+ordinal%900)::text,'unit','ml','beverage_kind','water')))
        ) || CASE WHEN ordinal=0 THEN jsonb_build_object('caller_revision_key','capacity-seed')
          ELSE jsonb_build_object(
            'external_record_ref',jsonb_build_object('system_id',$2::text,'record_id',source_id,'external_version','1'),
            'upstream_change',jsonb_build_object('stream_id',stream_id,'stream_seq',ordinal,'event_id',event_id))
          END AS document
      FROM staged`, [tenant, externalSystem]);
    await client.query(`INSERT INTO operations (operation_id,tenant_id,owner_id,grant_id,entity_id,domains,stream_id,result,applied_at)
      SELECT operation_id,tenant_id,owner_id,
        owner_id || CASE WHEN ordinal=0 THEN '-writer' ELSE '-importer' END,entity_id,ARRAY['hydration'],
        CASE WHEN ordinal>0 THEN stream_id END,
        jsonb_build_object('operation_id',operation_id,'status','applied','source_id',source_id,'source_version',1,
          'visibility_generation',generation),occurred_at FROM cap_sources`);
    await client.query(`INSERT INTO sources (tenant_id,owner_id,source_id,group_id,entity_id,domains,kind,head_version)
      SELECT tenant_id,owner_id,source_id,source_id,entity_id,ARRAY['hydration'],kind,1 FROM cap_sources`);
    await client.query(`INSERT INTO source_revisions (tenant_id,owner_id,source_id,version,caller_revision_key,request_hash,operation_id,document)
      SELECT tenant_id,owner_id,source_id,1,CASE WHEN ordinal=0 THEN 'capacity-seed' END,request_hash,operation_id,document FROM cap_sources`);
    await client.query(`INSERT INTO external_bindings
        (tenant_id,owner_id,system_id,record_id,stream_id,external_version,snapshot_hash,source_id,source_version)
      SELECT tenant_id,owner_id,$1,source_id,stream_id,'1',request_hash,source_id,1 FROM cap_sources WHERE ordinal>0`, [externalSystem]);
    await client.query(`INSERT INTO inbox (tenant_id,owner_id,stream_id,stream_seq,event_id,request_hash,operation_id,grant_id,policy_epoch,document)
      SELECT tenant_id,owner_id,stream_id,ordinal,event_id,request_hash,operation_id,owner_id || '-importer',1,document
      FROM cap_sources WHERE ordinal>0`);
    await client.query(`SELECT setval('visibility_generation_seq', (SELECT max(generation) FROM cap_sources))`);
  });
  await database.query("ANALYZE sources; ANALYZE source_revisions; ANALYZE operations; ANALYZE external_bindings; ANALYZE external_streams");
}

export function input(owner: Owner, id: string, index: number) {
  return {
    source_id: id, source_group_id: id, about_entity_id: owner.entity, lifecycle: "active", domains: [hydration], timezone: "UTC",
    occurred: { occurred_from: "2026-02-18T14:30:00Z", time_precision: "minute", timezone: "UTC", basis: "user_explicit" },
    content: { structured: { schema_id: "hydration.beverage", schema_version: 1,
      data: { value: String(140 + index % 850), unit: "ml", beverage_kind: "water" } } },
  };
}
