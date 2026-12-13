// Media jobs (T-516, CNT-011/012, ADR-010; behind `feature.content.media`): queued on the current
// version of a video (or audio) asset the caller may upload to in its unit. Limits are checked
// before queueing: the input's size, the number and length of clips, and — once a probe has
// measured it — the input's duration. The worker claims a job with a lease; a job whose runner
// died or failed is taken again once, then fails with its error (MAX_ATTEMPTS = 2).
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { writeAudit } from '../audit/index.ts';
import type { Actor, AssetRow } from './assets.ts';

export const MEDIA_FEATURE = 'feature.content.media' as const;
export const MAX_INPUT_BYTES = 500 * 1024 * 1024;
export const MAX_DURATION_SECONDS = 3 * 3600;
export const MAX_ATTEMPTS = 2;

const range = z
  .strictObject({ start: z.number().min(0), end: z.number().positive() })
  .refine((value) => value.end > value.start && value.end - value.start <= 600, {
    message: 'a clip lasts more than 0 and at most 600 seconds',
  });
export const mediaJobCreate = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('probe') }),
  z.strictObject({ kind: z.literal('transcode') }),
  z.strictObject({
    kind: z.literal('clips'),
    ranges: z.array(range).min(1).max(20),
    crop_9_16: z.boolean().default(false),
  }),
  z.strictObject({ kind: z.literal('frames'), at: z.array(z.number().min(0)).min(1).max(20) }),
]);
export type MediaJobInput = z.infer<typeof mediaJobCreate>;
/** Jobs queued by transcripts (T-518): the audio for speech to text, or subtitles burned in. */
export type MediaJobSpec =
  | MediaJobInput
  | { kind: 'transcript' }
  | { kind: 'burn_in'; transcript_id: string; transcript_version: number };

export interface MediaJobRow {
  id: string;
  tenant_id: string;
  business_unit_id: string;
  asset_id: string;
  asset_version: number;
  kind: MediaJobSpec['kind'] | 'cover';
  params: Record<string, unknown>;
  status: 'queued' | 'running' | 'done' | 'failed';
  attempts: number;
  error: string | null;
  result: Record<string, unknown> | null;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

export const JOB_COLUMNS = `j.id, j.tenant_id, j.business_unit_id, j.asset_id, j.asset_version,
  j.kind, j.params, j.status, j.attempts, j.error, j.result, j.created_by, j.created_at,
  j.updated_at`;

/** Why the input may not be queued, or null: too large, or longer than the limit once probed. */
async function inputRefusal(db: Queryable, asset: AssetRow, input: MediaJobSpec) {
  const { rows } = await db.query<{ size_bytes: string; duration: string | null }>(
    `SELECT v.size_bytes,
            (SELECT j.result -> 'input' ->> 'duration' FROM cntn.media_job j
              WHERE j.asset_id = v.asset_id AND j.asset_version = v.number AND j.status = 'done'
              ORDER BY j.updated_at DESC LIMIT 1) AS duration
       FROM cntn.asset_version v WHERE v.asset_id = $1 AND v.number = $2`,
    [asset.id, asset.current_version],
  );
  const row = rows[0];
  if (!row) return 'MEDIA_NOT_FOUND';
  if (Number(row.size_bytes) > MAX_INPUT_BYTES) return 'MEDIA_TOO_LARGE';
  const duration = row.duration === null ? null : Number(row.duration);
  if (duration !== null && duration > MAX_DURATION_SECONDS) return 'MEDIA_TOO_LONG';
  if (
    input.kind === 'clips' &&
    duration !== null &&
    input.ranges.some((item) => item.end > duration)
  )
    return 'MEDIA_RANGE_OUTSIDE';
  return null;
}

export async function createMediaJob(
  tx: ClientBase,
  actor: Actor,
  input: { asset: AssetRow; job: MediaJobSpec },
) {
  const { asset, job } = input;
  if (asset.kind !== 'video' && asset.kind !== 'audio') return 'MEDIA_NOT_VIDEO' as const;
  const refusal = await inputRefusal(tx, asset, job);
  if (refusal) return refusal;
  const { kind, ...params } = job;
  const { rows } = await tx.query<MediaJobRow>(
    `INSERT INTO cntn.media_job AS j (tenant_id, business_unit_id, asset_id, asset_version, kind,
       params, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${JOB_COLUMNS}`,
    [
      actor.access.tenantId,
      asset.business_unit_id,
      asset.id,
      asset.current_version,
      kind,
      JSON.stringify(params),
      actor.actorId,
    ],
  );
  const row = rows[0] as MediaJobRow;
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: 'content.asset.upload',
    entity_type: 'content.media_job',
    entity_id: row.id,
    changes: { kind, version: row.asset_version },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
  return row;
}

export async function listMediaJobs(db: Queryable, assetId: string) {
  const { rows } = await db.query<MediaJobRow>(
    `SELECT ${JOB_COLUMNS} FROM cntn.media_job j WHERE j.asset_id = $1
      ORDER BY j.created_at DESC LIMIT 100`,
    [assetId],
  );
  return rows;
}

/** The oldest queued job, or a running one whose lease ran out; attempts counts this take. */
export async function claimMediaJob(db: Queryable, leaseMs: number) {
  const { rows } = await db.query<MediaJobRow>(
    `UPDATE cntn.media_job AS j SET status = 'running', attempts = j.attempts + 1,
       lease_until = now() + make_interval(secs => $1::double precision / 1000), updated_at = now()
      WHERE j.id = (SELECT id FROM cntn.media_job
                     WHERE status = 'queued' OR (status = 'running' AND lease_until < now())
                     ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING ${JOB_COLUMNS}`,
    [leaseMs],
  );
  return rows[0];
}

/** A take that ended without a result: queued again while attempts remain, else failed. */
export async function retryOrFail(db: Queryable, job: MediaJobRow, error: string) {
  const final = job.attempts >= MAX_ATTEMPTS;
  await db.query(
    `UPDATE cntn.media_job SET status = $2, error = $3, lease_until = NULL, updated_at = now()
      WHERE id = $1`,
    [job.id, final ? 'failed' : 'queued', final ? error : null],
  );
  return final ? ('failed' as const) : ('queued' as const);
}
