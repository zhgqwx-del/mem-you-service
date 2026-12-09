ALTER TABLE idempotency_keys ADD COLUMN request_route text NOT NULL DEFAULT '/v1/sources:upsert';
ALTER TABLE idempotency_keys DROP CONSTRAINT idempotency_keys_pkey;
ALTER TABLE idempotency_keys ADD PRIMARY KEY (tenant_id, owner_id, grant_id, request_route, request_key);

CREATE TABLE memories (
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  memory_id text NOT NULL,
  entity_id text NOT NULL,
  source_group_id text NOT NULL,
  head_version bigint NOT NULL CHECK (head_version > 0),
  PRIMARY KEY (tenant_id, owner_id, memory_id),
  UNIQUE (tenant_id, owner_id, entity_id, source_group_id)
);

CREATE TABLE memory_revisions (
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  memory_id text NOT NULL,
  version bigint NOT NULL CHECK (version > 0),
  source_id text NOT NULL,
  source_version bigint NOT NULL CHECK (source_version > 0),
  operation_id text NOT NULL UNIQUE REFERENCES operations,
  document jsonb NOT NULL,
  PRIMARY KEY (tenant_id, owner_id, memory_id, version),
  FOREIGN KEY (tenant_id, owner_id, memory_id) REFERENCES memories,
  FOREIGN KEY (tenant_id, owner_id, source_id, source_version) REFERENCES source_revisions
);
