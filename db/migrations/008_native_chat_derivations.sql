CREATE TABLE native_chat_derivation_jobs (
  job_sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  source_id text NOT NULL,
  source_version bigint NOT NULL,
  grant_id text NOT NULL,
  policy_epoch bigint NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'conflict', 'suppressed')),
  PRIMARY KEY (tenant_id, owner_id, source_id, source_version),
  FOREIGN KEY (tenant_id, owner_id, source_id, source_version) REFERENCES source_revisions,
  FOREIGN KEY (tenant_id, owner_id, grant_id) REFERENCES grants (tenant_id, owner_id, grant_id)
);

CREATE INDEX native_chat_derivation_jobs_pending ON native_chat_derivation_jobs (job_sequence) WHERE status='pending';

CREATE TABLE native_chat_memory_slots (
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  source_system_id text NOT NULL,
  conversation_id text NOT NULL,
  slot text NOT NULL,
  memory_id text NOT NULL,
  memory_kind text NOT NULL CHECK (memory_kind IN ('fact_evidence', 'explicit_preference', 'explicit_constraint', 'unresolved_item')),
  PRIMARY KEY (tenant_id, owner_id, source_system_id, conversation_id, slot),
  UNIQUE (tenant_id, owner_id, memory_id),
  FOREIGN KEY (tenant_id, owner_id, memory_id) REFERENCES memories
);
