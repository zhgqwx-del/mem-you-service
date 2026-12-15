ALTER TABLE lifecycle_consumers ADD COLUMN domain text NOT NULL DEFAULT 'hydration'
  CHECK (domain IN ('hydration', 'health.weight'));
