ALTER TABLE record_feedback
  ADD COLUMN history_query_hash text,
  ADD CHECK (history_query_hash IS NULL OR (requested AND history_query_hash ~ '^[0-9a-f]{64}$'));
