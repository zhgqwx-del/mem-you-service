CREATE TABLE native_chat_registrations (
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  grant_id text NOT NULL,
  source_system_id text NOT NULL,
  entity_id text NOT NULL,
  PRIMARY KEY (tenant_id, owner_id, grant_id, source_system_id),
  FOREIGN KEY (tenant_id, owner_id, grant_id) REFERENCES grants (tenant_id, owner_id, grant_id)
);

CREATE TABLE native_chat_origins (
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  source_system_id text NOT NULL,
  conversation_id text NOT NULL,
  item_id text NOT NULL,
  source_id text NOT NULL,
  PRIMARY KEY (tenant_id, owner_id, source_system_id, conversation_id, item_id),
  UNIQUE (tenant_id, owner_id, source_id),
  FOREIGN KEY (tenant_id, owner_id, source_id) REFERENCES sources
);
