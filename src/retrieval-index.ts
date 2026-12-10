import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { transaction, verifySchema } from "./db.ts";
import { openLifecycle, type RecoveryAdmission } from "./lifecycle-admission.ts";
import { ApiError } from "./protocol.ts";

const representation = "nfkc-char-bigram-96-v1";
export const retrievalGenerationPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export type RetrievalIndexGate = { required?: boolean; expectedGeneration?: string; recoveryCheckpoint?: string };

function unavailable() {
  return new ApiError(503, "PLANNED_CHANNEL_UNAVAILABLE", "The retrieval generation could not be verified.", true);
}

export async function readRetrievalGeneration(client: PoolClient, gate?: RetrievalIndexGate): Promise<string | undefined> {
  const current = (await client.query<{ generation_id: string; state: string; representation: string;
    recovery_checkpoint_sha256: string | null }>(`SELECT generation_id,state,representation,recovery_checkpoint_sha256
    FROM index_generation WHERE singleton`)).rows[0];
  if (!current && !gate?.required && gate?.expectedGeneration === undefined) return;
  if (!current || current.state !== "active" || current.representation !== representation
    || (gate?.expectedGeneration !== undefined && gate.expectedGeneration !== current.generation_id)
    || (gate?.recoveryCheckpoint !== undefined && (!gate.expectedGeneration
      || gate.recoveryCheckpoint !== current.recovery_checkpoint_sha256))) throw unavailable();
  return current.generation_id;
}

export async function rebuildRetrievalIndex(database: Pool, controlDirectory: string, recovery?: RecoveryAdmission) {
  if (!controlDirectory) throw unavailable();
  await verifySchema(database);
  // The existing lifecycle lease excludes both journal-backed and unconfigured online instances.
  const lifecycle = await openLifecycle(database, controlDirectory, recovery);
  const generationId = randomUUID();
  try {
    await lifecycle.run(() => transaction(database, async client => {
      await client.query("DELETE FROM index_generation WHERE singleton");
      await client.query(`INSERT INTO index_generation (generation_id,state,representation,recovery_checkpoint_sha256)
        VALUES ($1,'building',$2,$3)`, [generationId, representation, recovery?.journalCheckpointSha256 ?? null]);
    }));

    // Persist building separately so an interrupted publication cannot reopen the previous generation.
    return await lifecycle.run(() => transaction(database, async client => {
      await client.query("LOCK TABLE sources,source_revisions,lifecycle_erased_sources,external_streams IN SHARE MODE");
      if (recovery && (await client.query(`SELECT 1 FROM external_streams
        WHERE health<>'healthy' OR applied_through_seq<>highest_received_seq LIMIT 1`)).rowCount) throw unavailable();
      await client.query(`INSERT INTO retrieval_projection
        (generation_id,tenant_id,owner_id,source_id,source_version,lexical_text,embedding,canonical_sha256)
        SELECT $1,tenant_id,owner_id,source_id,source_version,lexical_text,
          retrieval_feature_vector(lexical_text),canonical_sha256 FROM retrieval_canonical_input`, [generationId]);
      const mismatch = await client.query(`SELECT 1 FROM retrieval_canonical_input c FULL JOIN retrieval_projection p
        USING (tenant_id,owner_id,source_id,source_version,lexical_text,canonical_sha256)
        WHERE c.tenant_id IS NULL OR p.tenant_id IS NULL OR p.generation_id<>$1
          OR p.embedding<>retrieval_feature_vector(c.lexical_text) LIMIT 1`, [generationId]);
      if (mismatch.rowCount) throw unavailable();
      const proof = (await client.query<{ count: number; digest: string }>(`SELECT count(*)::integer AS count,
        encode(sha256(convert_to(coalesce(string_agg(jsonb_build_array(tenant_id,owner_id,source_id,source_version,
          canonical_sha256)::text, E'\n' ORDER BY tenant_id COLLATE "C",owner_id COLLATE "C",source_id COLLATE "C"), ''), 'UTF8')), 'hex') AS digest
        FROM retrieval_projection WHERE generation_id=$1`, [generationId])).rows[0]!;
      const update = await client.query(`UPDATE index_generation SET state='active',projected_rows=$2,proof_sha256=$3,
        published_at=clock_timestamp() WHERE singleton AND generation_id=$1 AND state='building'`,
      [generationId, proof.count, proof.digest]);
      if (update.rowCount !== 1) throw unavailable();
      return { generationId, projectedRows: proof.count, proofSha256: proof.digest };
    }));
  } finally { await lifecycle.close(); }
}
