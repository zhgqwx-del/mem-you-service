CREATE TABLE context_bundles (
  bundle_id text PRIMARY KEY,
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  grant_id text NOT NULL,
  entity_id text NOT NULL,
  session_id text NOT NULL,
  turn_id text NOT NULL,
  preparation_revision bigint NOT NULL CHECK (preparation_revision > 0),
  request_key text NOT NULL,
  request_hash text NOT NULL,
  bundle_hash text NOT NULL,
  snapshot jsonb NOT NULL,
  metadata jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  UNIQUE (tenant_id, owner_id, grant_id, request_key),
  UNIQUE (tenant_id, owner_id, grant_id, session_id, turn_id, preparation_revision)
);

CREATE INDEX hydration_source_candidates ON sources (tenant_id, owner_id, entity_id, source_id)
  WHERE kind='external_record' AND domains=ARRAY['hydration']::text[];
