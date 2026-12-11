CREATE TABLE lifecycle_storage (
  active boolean PRIMARY KEY CHECK (active),
  journal_id text NOT NULL UNIQUE
);

CREATE TABLE lifecycle_service_clients (
  token_hash text PRIMARY KEY,
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  agent_id text NOT NULL,
  actions text[] NOT NULL
);

CREATE TABLE lifecycle_operations (
  operation_id text PRIMARY KEY,
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('source_erased', 'grant_revoked')),
  request_key text NOT NULL,
  request_hash text NOT NULL,
  entity_id text,
  stream_id text,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, owner_id, actor_id, action, request_key)
);

CREATE TABLE lifecycle_erased_sources (
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  source_id text NOT NULL,
  source_group_id text NOT NULL,
  entity_id text NOT NULL,
  stream_id text NOT NULL,
  system_id text NOT NULL,
  record_id text NOT NULL,
  operation_id text NOT NULL REFERENCES lifecycle_operations,
  PRIMARY KEY (tenant_id, owner_id, source_id),
  UNIQUE (tenant_id, owner_id, system_id, record_id)
);

CREATE TABLE lifecycle_revoked_grants (
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  grant_id text NOT NULL,
  policy_epoch bigint NOT NULL CHECK (policy_epoch > 0),
  operation_id text NOT NULL REFERENCES lifecycle_operations,
  PRIMARY KEY (tenant_id, owner_id, grant_id)
);

CREATE TABLE lifecycle_consumers (
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  consumer_id text NOT NULL,
  grant_id text NOT NULL,
  agent_id text NOT NULL,
  session_id text NOT NULL,
  cleanup_token_hash text NOT NULL,
  request_hash text NOT NULL,
  request_key text NOT NULL,
  entities text[] NOT NULL,
  streams text[] NOT NULL,
  initial_cursor text NOT NULL,
  lease_expires_at timestamptz NOT NULL,
  last_acked bigint NOT NULL DEFAULT 0,
  delivered_through bigint NOT NULL DEFAULT 0,
  last_seq bigint NOT NULL DEFAULT 0,
  revoked boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, owner_id, consumer_id),
  CHECK (0 <= last_acked AND last_acked <= delivered_through AND delivered_through <= last_seq)
);

CREATE TABLE lifecycle_changes (
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  consumer_id text NOT NULL,
  change_seq bigint NOT NULL CHECK (change_seq > 0),
  cursor_token text NOT NULL UNIQUE,
  operation_id text NOT NULL REFERENCES lifecycle_operations,
  event jsonb NOT NULL,
  PRIMARY KEY (tenant_id, owner_id, consumer_id, change_seq),
  UNIQUE (tenant_id, owner_id, consumer_id, operation_id),
  FOREIGN KEY (tenant_id, owner_id, consumer_id) REFERENCES lifecycle_consumers
);

CREATE INDEX lifecycle_change_operations ON lifecycle_changes (operation_id);

CREATE TABLE lifecycle_acks (
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  consumer_id text NOT NULL,
  request_key text NOT NULL,
  request_hash text NOT NULL,
  receipt jsonb NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (tenant_id, owner_id, consumer_id, request_key),
  FOREIGN KEY (tenant_id, owner_id, consumer_id) REFERENCES lifecycle_consumers
);

ALTER TABLE context_bundles ADD COLUMN consumer_id text, ADD COLUMN lifecycle_invalidated boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX local_hydration_single_bundle ON context_bundles (tenant_id,owner_id,consumer_id)
  WHERE consumer_id IS NOT NULL;
ALTER TABLE memories ADD COLUMN erased boolean NOT NULL DEFAULT false;
