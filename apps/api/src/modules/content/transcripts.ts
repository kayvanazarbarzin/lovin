// Transcripts of content video and audio (T-518, CNT-011, ADR-010 §4; behind
// `feature.content.transcripts`). A transcript belongs to one asset and language and is seen and
// edited by whoever may see or upload to its asset. Every save is a version: speech to text
// (`stt`), a person, or the AI gateway (`ai`, a translation or rewrite). An `ai` current version is
// not exported or burned in until a person reviews it by saving a version of their own.
import type { Queryable } from '@lavin/events';
import { normalizePersian } from '@lavin/i18n';
import type { Access } from '@lavin/authz';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { writeAudit } from '../audit/index.ts';
import { findAsset, type Actor, type AssetRow } from './assets.ts';
import { MAX_DURATION_SECONDS } from './media-jobs.ts';

export const TRANSCRIPTS_FEATURE = 'feature.content.transcripts' as const;
export const LANGUAGES = ['fa', 'en', 'ar', 'tr'] as const;
export type Language = (typeof LANGUAGES)[number];

const seconds = z.number().min(0).max(MAX_DURATION_SECONDS);
const segment = z
  .strictObject({
    start: seconds,
    end: seconds,
    text: z.string().trim().min(1).max(1000).transform(normalizePersian),
  })
  .refine((value) => value.end >= value.start, { message: 'a segment ends before it starts' });
export const segmentsInput = z
  .array(segment)
  .min(1)
  .max(5000)
  .refine(
    (items) =>
      items.every((item, index) => index === 0 || item.start >= (items[index - 1]?.start ?? 0)),
    {
      message: 'segments are ordered by their start',
    },
  );

export interface StoredSegment {
  start: number;
  end: number;
  text: string;
  confidence?: number;
}
export type Origin = 'stt' | 'person' | 'ai';

/** A transcript with its current version's origin and provenance; the list reads no segments. */
export interface TranscriptSummaryRow {
  id: string;
  tenant_id: string;
  business_unit_id: string;
  asset_id: string;
  language: string;
  source_id: string | null;
  media_job_id: string | null;
  current_version: number;
  version: number;
  created_by: string;
  created_at: Date;
  updated_at: Date;
  origin: Origin;
  ai: Record<string, unknown> | null;
  segment_count: number;
}

export interface TranscriptRow extends TranscriptSummaryRow {
  segments: StoredSegment[];
}

const SUMMARY_COLUMNS = `t.id, t.tenant_id, t.business_unit_id, t.asset_id, t.language,
  t.source_id, t.media_job_id, t.current_version, t.version::int AS version, t.created_by,
  t.created_at, t.updated_at, v.origin, v.ai, jsonb_array_length(v.segments) AS segment_count`;
const COLUMNS = `${SUMMARY_COLUMNS}, v.segments`;
const FROM = `cntn.transcript t JOIN cntn.transcript_version v
  ON v.transcript_id = t.id AND v.number = t.current_version`;

export const isReviewed = (transcript: Pick<TranscriptRow, 'origin'>) => transcript.origin !== 'ai';

/** The transcript and its asset, when the caller holds `permission` on the asset. */
export async function findTranscript(
  db: Queryable,
  access: Access,
  input: { id: string; permission: string; lock?: boolean },
) {
  const { rows } = await db.query<TranscriptRow>(
    `SELECT ${COLUMNS} FROM ${FROM} WHERE t.id = $1 AND t.tenant_id = $2
      ${input.lock ? 'FOR UPDATE OF t' : ''}`,
    [input.id, access.tenantId],
  );
  const transcript = rows[0];
  if (!transcript) return undefined;
  const asset = await findAsset(db, access, {
    id: transcript.asset_id,
    permission: input.permission,
  });
  return asset && { transcript, asset };
}

export async function listTranscripts(db: Queryable, assetId: string) {
  const { rows } = await db.query<TranscriptSummaryRow>(
    `SELECT ${SUMMARY_COLUMNS} FROM ${FROM} WHERE t.asset_id = $1
      ORDER BY t.created_at DESC LIMIT 100`,
    [assetId],
  );
  return rows;
}

export interface NewVersion {
  segments: StoredSegment[];
  origin: Origin;
  ai: Record<string, unknown> | null;
  createdBy: string;
}

async function insertVersion(
  tx: ClientBase,
  transcript: { id: string; tenant_id: string },
  input: NewVersion & { number: number },
) {
  await tx.query(
    `INSERT INTO cntn.transcript_version (tenant_id, transcript_id, number, segments, origin, ai,
       created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      transcript.tenant_id,
      transcript.id,
      input.number,
      JSON.stringify(input.segments),
      input.origin,
      input.ai && JSON.stringify(input.ai),
      input.createdBy,
    ],
  );
}

/** A new transcript of `asset` with its first version; returns its id. */
export async function insertTranscript(
  tx: ClientBase,
  input: {
    asset: Pick<AssetRow, 'id' | 'business_unit_id'> & { tenant_id: string };
    language: string;
    sourceId?: string;
    mediaJobId?: string;
    first: NewVersion;
  },
) {
  const { asset, first } = input;
  const { rows } = await tx.query<{ id: string; tenant_id: string }>(
    `INSERT INTO cntn.transcript (tenant_id, business_unit_id, asset_id, language, source_id,
       media_job_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, tenant_id`,
    [
      asset.tenant_id,
      asset.business_unit_id,
      asset.id,
      input.language,
      input.sourceId ?? null,
      input.mediaJobId ?? null,
      first.createdBy,
    ],
  );
  const row = rows[0] as { id: string; tenant_id: string };
  await insertVersion(tx, row, { ...first, number: 1 });
  return row.id;
}

/** The next version of a locked transcript; it becomes the current one. */
export async function addVersion(tx: ClientBase, transcript: TranscriptRow, input: NewVersion) {
  const number = transcript.current_version + 1;
  await insertVersion(tx, transcript, { ...input, number });
  await tx.query(
    `UPDATE cntn.transcript SET current_version = $2, version = version + 1, updated_at = now()
      WHERE id = $1`,
    [transcript.id, number],
  );
}

export async function auditTranscript(
  tx: ClientBase,
  actor: Actor,
  input: { id: string; action: string; changes: Record<string, unknown> },
) {
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: input.action,
    entity_type: 'content.transcript',
    entity_id: input.id,
    changes: input.changes,
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
}

/** The transcript as the caller now sees it (after a write in the same transaction). */
export async function readTranscript(db: Queryable, id: string) {
  const { rows } = await db.query<TranscriptRow>(`SELECT ${COLUMNS} FROM ${FROM} WHERE t.id = $1`, [
    id,
  ]);
  return rows[0] as TranscriptRow;
}
