ALTER TABLE lifecycle_changes
  ALTER COLUMN operation_id DROP NOT NULL,
  ADD COLUMN source_operation_id text REFERENCES operations,
  ADD CONSTRAINT lifecycle_change_one_operation CHECK (num_nonnulls(operation_id, source_operation_id) = 1),
  ADD UNIQUE (tenant_id, owner_id, consumer_id, source_operation_id);
