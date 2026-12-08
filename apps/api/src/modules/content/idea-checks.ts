// Idea checks (T-313): duplicate candidates by trigram similarity of the normalized text and, when
// both ideas have one, embedding cosine similarity; the optional embedding itself; and the brief
// and asset references an idea may carry (same brand / same unit, voice note = audio asset).
import type { Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import { ownedScope, READ } from './content-record.ts';

/** Trigram similarity at or above this is a near duplicate (typing variants score ~0.7–1). */
export const TEXT_THRESHOLD = 0.6;
/** Cosine similarity of bge-m3 vectors at or above this is a duplicate in meaning. */
export const MEANING_THRESHOLD = 0.92;
const EMBED_TIMEOUT_MS = 5_000;

export type Embed = (texts: string[]) => Promise<number[][]>;

export interface Candidate {
  id: string;
  body: string;
  score: number;
}

/** The text's embedding, or null without a gateway or when it fails/takes too long. */
export async function embedIdea(embed: Embed | null | undefined, text: string) {
  if (!embed) return null;
  const timeout = new Promise<null>((done) => setTimeout(() => done(null), EMBED_TIMEOUT_MS));
  const vector = await Promise.race([embed([text]).then((vectors) => vectors[0] ?? null), timeout]);
  return vector ?? null;
}

/** Up to five earlier ideas of the unit the caller can see, best match first. */
export async function findDuplicates(
  db: Queryable,
  access: Access,
  input: { unitId: string; normalized: string; vector: number[] | null; excludeId?: string },
): Promise<Candidate[]> {
  const scope = ownedScope(access, READ, 6);
  const { rows } = await db.query<Candidate>(
    `WITH scored AS (
       SELECT x.id, x.body, x.created_at, similarity(x.normalized_body, $2) AS text_score,
              CASE WHEN $3::vector IS NULL OR x.embedding IS NULL THEN 0
                   ELSE 1 - (x.embedding <=> $3::vector) END AS meaning_score
         FROM cntn.idea x
        WHERE x.business_unit_id = $1 AND x.status <> 'archived'
          AND ($4::uuid IS NULL OR x.id <> $4) AND ${scope.text})
     SELECT id, body, greatest(text_score, meaning_score)::float8 AS score FROM scored
      WHERE text_score >= $5 OR meaning_score >= ${MEANING_THRESHOLD}
      ORDER BY score DESC, created_at LIMIT 5`,
    [
      input.unitId,
      input.normalized,
      input.vector ? JSON.stringify(input.vector) : null,
      input.excludeId ?? null,
      TEXT_THRESHOLD,
      ...scope.values,
    ],
  );
  return rows.map((row) => ({ ...row, score: Math.round(row.score * 1000) / 1000 }));
}

export interface IdeaRefs {
  brandId: string;
  unitId: string;
  briefId?: string | null | undefined;
  assetId?: string | null | undefined;
  voiceAssetId?: string | null | undefined;
}

/** Null when every given reference fits, else the problem code. */
export async function checkRefs(db: Queryable, refs: IdeaRefs): Promise<string | null> {
  if (refs.briefId) {
    const { rows } = await db.query('SELECT 1 FROM cntn.brief WHERE id = $1 AND brand_id = $2', [
      refs.briefId,
      refs.brandId,
    ]);
    if (rows.length === 0) return 'UNKNOWN_BRIEF';
  }
  for (const [id, audio] of [
    [refs.assetId, false],
    [refs.voiceAssetId, true],
  ] as const) {
    if (!id) continue;
    const { rows } = await db.query(
      `SELECT 1 FROM cntn.asset WHERE id = $1 AND business_unit_id = $2 AND deleted_at IS NULL
          AND ($3::boolean IS FALSE OR kind = 'audio')`,
      [id, refs.unitId, audio],
    );
    if (rows.length === 0) return audio ? 'UNKNOWN_VOICE_ASSET' : 'UNKNOWN_ASSET';
  }
  return null;
}
