// Knowledge ingestion job (T-304), run by apps/worker. Picks `pending` documents, reads the stored
// file, chunks the normalized text and embeds it through the AI gateway. Parsing and embedding run
// outside any transaction; the chunks of the processed version, the removal of older chunks and
// `indexed` are written in one transaction, only if the document is still pending at that version.
// A worker that stops mid-job leaves the document pending, and the next run starts it again.
// With the knowledge gate on (T-421) the live chunks stay: the new ones are stored as candidates
// (`pending_eval`), replacing only an earlier candidate, and the document waits for its EVAL run.
import { randomUUID } from 'node:crypto';
import type { ObjectStore } from '@lavin/files';
import { readKnowledgeGate } from '@lavin/settings';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';
import { chunkText } from './chunk.ts';
import { extractText, UnreadableFile } from './formats.ts';
import type { KnowledgeType } from './schema.ts';

export type Embed = (texts: string[]) => Promise<number[][]>;
export interface IngestDeps {
  pool: Pool;
  tenantId: string;
  store: ObjectStore;
  embed: Embed;
}
interface Pending {
  id: string;
  tenant_id: string;
  version: number;
  object_key: string | null;
  file_type: KnowledgeType | null;
}
const EMBED_BATCH = 32;

async function embedAll(embed: Embed, chunks: string[]) {
  const vectors: number[][] = [];
  for (let start = 0; start < chunks.length; start += EMBED_BATCH)
    vectors.push(...(await embed(chunks.slice(start, start + EMBED_BATCH))));
  if (vectors.length !== chunks.length) throw new Error('embedding count does not match chunks');
  return vectors;
}

/** Locks the row; false when another run finished it or a newer file replaced it meanwhile. */
async function stillPending(tx: PoolClient, document: Pending) {
  const { rows } = await tx.query<{ version: number; status: string }>(
    'SELECT version, status FROM know.document WHERE id = $1 FOR UPDATE',
    [document.id],
  );
  return rows[0]?.status === 'pending' && rows[0].version === document.version;
}

function auditOutcome(
  tx: PoolClient,
  document: Pending,
  outcome: { failure?: string; chunks: number; gated: boolean },
) {
  return writeAudit(tx, {
    tenant_id: document.tenant_id,
    actor_type: 'system',
    actor_id: 'knowledge-ingest',
    action: outcome.failure ? 'ai.knowledge.failed' : 'ai.knowledge.indexed',
    entity_type: 'knowledge_document',
    entity_id: document.id,
    changes: {
      version: document.version,
      chunks: outcome.chunks,
      reason: outcome.failure ?? null,
      awaiting_eval: outcome.gated,
    },
    outcome: outcome.failure ? 'error' : 'success',
    correlation_id: randomUUID(),
  });
}

/** Gate off: every chunk of the document goes; gate on: only an earlier candidate's. */
async function dropReplacedChunks(tx: PoolClient, document: Pending) {
  const gated = (await readKnowledgeGate(tx, document.tenant_id)).enabled;
  await tx.query('DELETE FROM know.chunk WHERE document_id = $1 AND (pending_eval OR NOT $2)', [
    document.id,
    gated,
  ]);
  return gated;
}

async function saveChunks(pool: Pool, document: Pending, chunks: string[], vectors: number[][]) {
  await transaction(pool, async (tx) => {
    if (!(await stillPending(tx, document))) return;
    const gated = await dropReplacedChunks(tx, document);
    await tx.query(
      `INSERT INTO know.chunk (tenant_id, document_id, doc_version, chunk_index, content, tsv,
         embedding, classification, acl_scope_type, acl_scope_ids, pending_eval)
       SELECT d.tenant_id, d.id, d.version, part.ordinality - 1, part.content,
              to_tsvector('simple', part.content), part.vector::vector,
              d.classification, d.acl_scope_type, d.acl_scope_ids, $4
         FROM know.document d,
              unnest($2::text[], $3::text[]) WITH ORDINALITY AS part(content, vector, ordinality)
        WHERE d.id = $1`,
      [document.id, chunks, vectors.map((vector) => JSON.stringify(vector)), gated],
    );
    await tx.query(
      `UPDATE know.document
          SET status = CASE WHEN $2 THEN 'pending_eval' ELSE 'indexed' END, gate_run_id = NULL,
              failure_reason = NULL, updated_at = now()
        WHERE id = $1`,
      [document.id, gated],
    );
    await auditOutcome(tx, document, { chunks: chunks.length, gated });
  });
}

async function markFailed(pool: Pool, document: Pending, reason: string) {
  await transaction(pool, async (tx) => {
    if (!(await stillPending(tx, document))) return;
    const gated = await dropReplacedChunks(tx, document);
    await tx.query(
      `UPDATE know.document SET status = 'failed', failure_reason = $2, updated_at = now()
        WHERE id = $1`,
      [document.id, reason],
    );
    await auditOutcome(tx, document, { failure: reason, chunks: 0, gated });
  });
}

async function chunksOf(deps: IngestDeps, document: Pending) {
  if (!document.object_key || !document.file_type) throw new UnreadableFile('no_file');
  const bytes = await deps.store.get(document.object_key);
  const chunks = chunkText(await extractText(document.file_type, bytes));
  if (!chunks.length) throw new UnreadableFile('no_text');
  return chunks;
}

async function ingestOne(deps: IngestDeps, document: Pending) {
  let chunks: string[];
  try {
    chunks = await chunksOf(deps, document);
  } catch (error) {
    if (!(error instanceof UnreadableFile)) throw error;
    return markFailed(deps.pool, document, error.reason);
  }
  const vectors = await embedAll(deps.embed, chunks);
  await saveChunks(deps.pool, document, chunks, vectors);
}

/** One batch; resolves true when a full batch was processed (more may be waiting). */
export async function ingestPendingDocuments(deps: IngestDeps, batch = 5): Promise<boolean> {
  const { rows } = await deps.pool.query<Pending>(
    `SELECT id, tenant_id, version, object_key, file_type FROM know.document
      WHERE tenant_id = $1 AND status = 'pending' ORDER BY created_at LIMIT $2`,
    [deps.tenantId, batch],
  );
  for (const document of rows) await ingestOne(deps, document);
  return rows.length === batch;
}

/** Embeds through the AI gateway's `/v1/embed` with the caller's service token. */
export function gatewayEmbedder(gateway: {
  url: string;
  token: () => Promise<string>;
  current?: () => Promise<string>;
}): Embed {
  return async (texts) => {
    const base = gateway.current ? await gateway.current() : gateway.url;
    const response = await fetch(new URL('/v1/embed', base), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${await gateway.token()}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ texts }),
      signal: AbortSignal.timeout(600_000),
    });
    if (!response.ok) throw new Error(`AI gateway embed failed (${response.status})`);
    return ((await response.json()) as { vectors: number[][] }).vectors;
  };
}
