ALTER TABLE lifecycle_operations DROP CONSTRAINT lifecycle_operations_action_check;
ALTER TABLE lifecycle_operations ADD CHECK (action IN ('source_erased', 'grant_revoked', 'native_chat_control'));

CREATE UNIQUE INDEX native_chat_control_event ON lifecycle_operations (tenant_id, owner_id, request_key)
  WHERE action='native_chat_control';

CREATE TABLE native_chat_gates (
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  source_system_id text NOT NULL,
  conversation_id text COLLATE "C" NOT NULL,
  control_kind text NOT NULL,
  control_generation bigint NOT NULL,
  operation_id text NOT NULL REFERENCES lifecycle_operations,
  PRIMARY KEY (tenant_id, owner_id, source_system_id, conversation_id),
  CHECK ((control_kind='access_revoked' AND control_generation=1) OR (control_kind='deleted' AND control_generation=2))
);
