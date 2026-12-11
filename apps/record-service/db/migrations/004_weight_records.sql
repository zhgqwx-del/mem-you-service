ALTER TABLE record_operations
  DROP CONSTRAINT record_operations_domain_check,
  DROP CONSTRAINT record_operations_kind_check,
  ADD CHECK (
    (domain = 'hydration' AND kind IN ('pending_input', 'confirmed_drink')) OR
    (domain = 'health.weight' AND kind IN ('confirmed_weight', 'corrected_weight'))
  );

ALTER TABLE records
  DROP CONSTRAINT records_domain_check,
  ADD CHECK (domain IN ('hydration', 'health.weight')),
  ADD UNIQUE (record_id, tenant_id, owner_id);

-- The formal record owns its outbox stream. An operation receipt remains immutable for each version.
ALTER TABLE record_outbox
  DROP CONSTRAINT record_outbox_record_id_tenant_id_owner_id_fkey,
  ADD FOREIGN KEY (record_id, tenant_id, owner_id) REFERENCES records (record_id, tenant_id, owner_id);

ALTER TABLE record_receipts
  DROP CONSTRAINT record_receipts_domain_check,
  DROP CONSTRAINT record_receipts_record_id_key,
  DROP CONSTRAINT record_receipts_record_id_tenant_id_owner_id_key,
  ADD CHECK (domain IN ('hydration', 'health.weight'));

CREATE UNIQUE INDEX record_receipts_version ON record_receipts (record_id, ((receipt->>'record_version')::bigint));

ALTER TABLE record_feedback
  DROP CONSTRAINT record_feedback_operation_id_key,
  ADD COLUMN review_record_id text,
  ADD COLUMN review_record_version bigint CHECK (review_record_version BETWEEN 1 AND 9007199254740991),
  ADD CHECK ((review_record_id IS NULL) = (review_record_version IS NULL)),
  ADD CHECK (review_record_id IS NULL OR (requested AND operation_id IS NOT NULL));

CREATE UNIQUE INDEX record_feedback_drink_operation ON record_feedback (operation_id) WHERE review_record_id IS NULL;
