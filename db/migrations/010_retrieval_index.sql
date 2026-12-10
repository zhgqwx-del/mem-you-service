CREATE TABLE index_generation (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  generation_id text NOT NULL UNIQUE,
  state text NOT NULL CHECK (state IN ('building', 'active')),
  representation text NOT NULL CHECK (representation = 'nfkc-char-bigram-96-v1'),
  projected_rows integer CHECK (projected_rows >= 0),
  proof_sha256 text CHECK (proof_sha256 ~ '^[0-9a-f]{64}$'),
  recovery_checkpoint_sha256 text CHECK (recovery_checkpoint_sha256 ~ '^[0-9a-f]{64}$'),
  published_at timestamptz,
  CHECK ((state = 'active' AND projected_rows IS NOT NULL AND proof_sha256 IS NOT NULL AND published_at IS NOT NULL)
    OR (state = 'building' AND projected_rows IS NULL AND proof_sha256 IS NULL AND published_at IS NULL))
);

CREATE TABLE retrieval_projection (
  generation_id text NOT NULL REFERENCES index_generation(generation_id) ON DELETE CASCADE,
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  source_id text NOT NULL,
  source_version bigint NOT NULL,
  lexical_text text NOT NULL,
  embedding real[] NOT NULL CHECK (cardinality(embedding) = 96 AND array_ndims(embedding) = 1),
  canonical_sha256 text NOT NULL CHECK (canonical_sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (generation_id, tenant_id, owner_id, source_id),
  FOREIGN KEY (tenant_id, owner_id, source_id, source_version)
    REFERENCES source_revisions(tenant_id, owner_id, source_id, version) ON DELETE CASCADE
);

-- This deterministic local representation uses Unicode character bigrams and unit L2 norm.
CREATE FUNCTION retrieval_feature_vector(input text) RETURNS real[]
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  clean text := regexp_replace(lower(normalize(coalesce(input, ''), NFKC)), '[[:space:][:punct:]，。？！：；、]', '', 'g');
  counts real[] := array_fill(0::real, ARRAY[96]);
  length_of_input integer := char_length(clean);
  bucket integer;
  norm double precision;
BEGIN
  IF length_of_input = 0 THEN RETURN counts; END IF;
  FOR position IN 1..greatest(length_of_input - 1, 1) LOOP
    bucket := 1 + (('x' || left(md5(substr(clean, position, 2)), 6))::bit(24)::integer % 96);
    counts[bucket] := counts[bucket] + 1;
  END LOOP;
  SELECT sqrt(sum(value::double precision * value)) INTO norm FROM unnest(counts) AS value;
  RETURN ARRAY(SELECT (value / norm)::real FROM unnest(counts) WITH ORDINALITY AS item(value, ord) ORDER BY ord);
END;
$$;

CREATE FUNCTION retrieval_cosine(candidate real[], query_vector real[]) RETURNS double precision
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT coalesce(sum(a::double precision * b), 0) FROM unnest(candidate, query_vector) AS dimensions(a, b);
$$;

CREATE VIEW retrieval_canonical_input AS
  SELECT s.tenant_id, s.owner_id, s.source_id, r.version AS source_version,
    lower(normalize(coalesce(r.document#>>'{content,text}', ''), NFKC)) AS lexical_text,
    encode(sha256(convert_to(r.document::text, 'UTF8')), 'hex') AS canonical_sha256
  FROM sources s JOIN source_revisions r
    ON (r.tenant_id, r.owner_id, r.source_id, r.version) = (s.tenant_id, s.owner_id, s.source_id, s.head_version)
  WHERE s.kind = 'external_record' AND s.domains = ARRAY['hydration']::text[]
    AND r.document->>'authority_kind' = 'external_committed' AND r.document->>'lifecycle' = 'active'
    AND r.document#>>'{content,structured,schema_id}' = 'hydration.beverage'
    AND r.document#>>'{content,structured,data,beverage_kind}' = 'water'
    AND NOT EXISTS (SELECT 1 FROM lifecycle_erased_sources e
      WHERE (e.tenant_id, e.owner_id, e.source_id) = (s.tenant_id, s.owner_id, s.source_id));

-- The writer otherwise needs no permission to mutate the retrieval tables directly.
SELECT set_config('search_path', format('%I, pg_catalog, pg_temp', current_schema()), true);
CREATE FUNCTION sync_retrieval_projection() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
DECLARE
  active_generation text;
  target_tenant text;
  target_owner text;
  target_source text;
BEGIN
  SELECT generation_id INTO active_generation FROM index_generation WHERE singleton AND state = 'active';
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF TG_OP = 'DELETE' THEN
    target_tenant := OLD.tenant_id; target_owner := OLD.owner_id; target_source := OLD.source_id;
  ELSE
    target_tenant := NEW.tenant_id; target_owner := NEW.owner_id; target_source := NEW.source_id;
  END IF;
  DELETE FROM retrieval_projection
    WHERE (generation_id, tenant_id, owner_id, source_id) = (active_generation, target_tenant, target_owner, target_source);
  INSERT INTO retrieval_projection (generation_id, tenant_id, owner_id, source_id, source_version, lexical_text, embedding, canonical_sha256)
    SELECT active_generation, tenant_id, owner_id, source_id, source_version, lexical_text,
      retrieval_feature_vector(lexical_text), canonical_sha256 FROM retrieval_canonical_input
    WHERE (tenant_id, owner_id, source_id) = (target_tenant, target_owner, target_source);
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION sync_retrieval_projection() FROM PUBLIC;
CREATE TRIGGER retrieval_projection_tracks_source_revision
AFTER INSERT OR UPDATE OF document OR DELETE ON source_revisions
FOR EACH ROW EXECUTE FUNCTION sync_retrieval_projection();
