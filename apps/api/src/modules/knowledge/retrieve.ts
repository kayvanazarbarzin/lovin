// Hybrid retrieval for RAG (T-305, ADR-004 §3, AT-09). One SQL statement: a vector candidate set
// (HNSW cosine) and a full-text candidate set, both filtered by tenant, classification and the
// chunk ACL *inside* the candidate query, so a chunk the caller may not see can never take a top-k
// slot; the two ranked lists are merged with reciprocal rank fusion (RRF).
// Who sees what (owner decision 2026-12-05): ACL membership — a tenant document for everyone in the
// tenant, a team document for members of one of its teams, a business-unit document for members of
// one of its units. `restricted` never enters RAG; service principals (no user) see `public` only.
// A version waiting for the knowledge gate (T-421, `pending_eval` chunks) is skipped, except by the
// gate's own EVAL run, which has to judge the answers it would give.
import { AuthzDeniedError, hasPermission, type Access } from '@lavin/authz';
import { normalizePersian } from '@lavin/i18n';
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import type { Embed } from './ingest.ts';

export interface RetrieveDeps {
  pool: Pool;
  embed: Embed;
}
export interface RetrieveOptions {
  k?: number;
  /** Only one candidate path; for diagnostics and the AT-09 checks. Default both (hybrid). */
  mode?: 'hybrid' | 'vector' | 'text';
  /** Also the chunks waiting for the knowledge gate: only for the gate's EVAL run. */
  candidates?: boolean | undefined;
}
export interface RetrievedChunk {
  chunk_id: string;
  document_id: string;
  doc_version: number;
  title: string;
  chunk_index: number;
  content: string;
  score: number;
  /** Cosine similarity of the chunk to the query; null in `text` mode (no query vector). */
  similarity: number | null;
}

export const MAX_K = 20;
const RRF_K = 60;
const MIN_CANDIDATES = 40;
const LISTS = {
  hybrid: ['vector_ranked', 'text_ranked'],
  vector: ['vector_ranked'],
  text: ['text_ranked'],
} as const;

/** Chunk rows (alias `c`) the caller may retrieve; parameters start at `firstParameter`. */
export function visibleChunks(access: Access, firstParameter: number) {
  const tenant = `c.tenant_id = $${firstParameter}`;
  if (!access.userId)
    return {
      text: `${tenant} AND c.classification = 'public' AND c.acl_scope_type = 'tenant'`,
      values: [access.tenantId],
    };
  const teams = `$${firstParameter + 1}::uuid[]`;
  const units = `$${firstParameter + 2}::uuid[]`;
  return {
    text: `${tenant} AND c.classification <> 'restricted' AND (c.acl_scope_type = 'tenant'
       OR (c.acl_scope_type = 'team' AND c.acl_scope_ids && ${teams})
       OR (c.acl_scope_type = 'business_unit' AND c.acl_scope_ids && ${units}))`,
    values: [access.tenantId, access.teamIds, access.businessUnitId ? [access.businessUnitId] : []],
  };
}

/** Text of the given chunks the caller may see (EVAL judges read what an answer cited, T-404). */
export async function chunkContents(pool: Pool, access: Access, chunkIds: string[]) {
  if (chunkIds.length === 0) return new Map<string, string>();
  const acl = visibleChunks(access, 2);
  const { rows } = await pool.query<{ id: string; content: string }>(
    `SELECT c.id, c.content FROM know.chunk c WHERE c.id = ANY($1::uuid[]) AND ${acl.text}`,
    [chunkIds, ...acl.values],
  );
  return new Map(rows.map((row) => [row.id, row.content]));
}

function hybridSql(acl: string, mode: NonNullable<RetrieveOptions['mode']>) {
  const vector = `vector_hits AS MATERIALIZED (
      SELECT c.id, c.embedding <=> $1::vector AS distance FROM know.chunk c
       WHERE ${acl} ORDER BY distance LIMIT $3),
    vector_ranked AS (
      SELECT id, row_number() OVER (ORDER BY distance, id) AS rank FROM vector_hits)`;
  // plainto_tsquery joins words with AND; a question rarely shares every word with a chunk, so
  // the same lexemes are joined with OR and ts_rank_cd orders by how many (and how close) match.
  const text = `text_query AS (
      SELECT replace(plainto_tsquery('simple', $2)::text, ' & ', ' | ')::tsquery AS q),
    text_ranked AS (
      SELECT c.id, row_number() OVER (ORDER BY ts_rank_cd(c.tsv, t.q) DESC, c.id) AS rank
        FROM know.chunk c, text_query t WHERE ${acl} AND c.tsv @@ t.q
       ORDER BY rank LIMIT $3)`;
  // Both candidate sets are always declared (parameter types stay known); PostgreSQL does not run
  // a SELECT CTE that nothing references, so a single-path mode scans only its own path.
  const ranked = LISTS[mode].map((name) => `SELECT id, rank FROM ${name}`).join(' UNION ALL ');
  return `WITH ${vector},
    ${text},
    fused AS (SELECT id, sum(1.0 / (${RRF_K} + rank))::float8 AS score FROM (${ranked}) h GROUP BY id)
    SELECT c.id AS chunk_id, c.document_id, c.doc_version, d.title, c.chunk_index, c.content, f.score,
           (1 - (c.embedding <=> $1::vector))::float8 AS similarity
      FROM fused f JOIN know.chunk c ON c.id = f.id JOIN know.document d ON d.id = c.document_id
     ORDER BY f.score DESC, c.id LIMIT $4`;
}

/** The caller's best `k` chunks for `query`, with document id + version for citations. */
export async function retrieve(
  deps: RetrieveDeps,
  access: Access,
  query: string,
  options: RetrieveOptions = {},
): Promise<RetrievedChunk[]> {
  if (!hasPermission(access, 'ai.knowledge.view') && !hasPermission(access, 'ai.chat.use'))
    throw new AuthzDeniedError('ai.chat.use');
  const text = normalizePersian(query).trim();
  if (!text) return [];
  const k = Math.min(Math.max(Math.trunc(options.k ?? 5), 1), MAX_K);
  const mode = options.mode ?? 'hybrid';
  const [vector] = mode === 'text' ? [undefined] : await deps.embed([text]);
  const acl = visibleChunks(access, 5);
  const scope = options.candidates ? acl.text : `${acl.text} AND NOT c.pending_eval`;
  return transaction(deps.pool, async (tx) => {
    // The ACL filter runs inside the HNSW scan; iterative scan keeps reading the index until
    // enough visible rows are found instead of returning fewer than asked.
    await tx.query(
      `SELECT set_config('hnsw.iterative_scan', 'relaxed_order', true),
              set_config('hnsw.ef_search', '100', true)`,
    );
    const { rows } = await tx.query<RetrievedChunk>(hybridSql(scope, mode), [
      vector ? JSON.stringify(vector) : null,
      text,
      Math.max(k * 4, MIN_CANDIDATES),
      k,
      ...acl.values,
    ]);
    return rows;
  });
}
