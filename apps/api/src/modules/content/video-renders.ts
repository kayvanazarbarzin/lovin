// Preview and compose jobs of a video project (T-555, ADR-013 §2, §4). Before anything is queued:
// the timeline is not empty, fits the tenant's `content.video_limits` (length, tracks: 413), its
// sources may still be used (422, or 413 when one is too large), and this Jalali month's render
// minutes cover its length (409; the default 0 refuses every render). Preview and compose both
// count, from when they are queued; a failed job gives its minutes back. A per-tenant advisory lock
// keeps parallel requests from overspending. The job keeps the render plan of the timeline as it
// was: a preview at 360p (or less, by the limit), a compose at the limit's resolution.
import { fromJalali, jalaliOf } from '@lavin/i18n';
import type { Queryable } from '@lavin/events';
import { readContentVideoLimits } from '@lavin/settings/content-video';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import type { Actor } from './assets.ts';
import { JOB_COLUMNS, type MediaJobRow } from './media-jobs.ts';
import { planOf } from './video-plan.ts';
import { sourceRefusal, type VideoProjectRow } from './video-projects.ts';
import { durationOf, timelineSchema } from './video-timeline.ts';

export const RENDER_KINDS = ['preview', 'compose'] as const;
export type RenderKind = (typeof RENDER_KINDS)[number];
const PREVIEW_SHORT = 360;

/** The UTC instant the current Jalali month began in Tehran. */
function monthStart(now = new Date()) {
  const today = jalaliOf(now);
  return fromJalali({ year: today.year, month: today.month, day: 1 });
}

async function usedSeconds(db: Queryable, tenantId: string) {
  const { rows } = await db.query<{ used: string }>(
    `SELECT coalesce(sum((params -> 'plan' ->> 'duration')::numeric), 0) AS used
       FROM cntn.media_job WHERE tenant_id = $1 AND kind IN ('preview', 'compose')
        AND status <> 'failed' AND created_at >= $2`,
    [tenantId, monthStart()],
  );
  return Number(rows[0]?.used ?? 0);
}

/** Why the project may not be rendered now, or null; `duration` is its length. */
async function renderRefusal(tx: ClientBase, project: VideoProjectRow, duration: number) {
  const limits = await readContentVideoLimits(tx, project.tenant_id);
  const timeline = project.timeline;
  if (duration === 0) return { refusal: 'VIDEO_EMPTY' as const, limits };
  if (duration > limits.max_seconds + 0.001) return { refusal: 'VIDEO_TOO_LONG' as const, limits };
  if (timeline.tracks.length > limits.max_tracks)
    return { refusal: 'VIDEO_TOO_MANY_TRACKS' as const, limits };
  const where = { tenantId: project.tenant_id, businessUnitId: project.business_unit_id, timeline };
  const refusal = await sourceRefusal(tx, where);
  if (refusal) return { refusal, limits };
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `video-render:${project.tenant_id}`,
  ]);
  const left = limits.monthly_render_minutes * 60 - (await usedSeconds(tx, project.tenant_id));
  return { refusal: duration > left ? ('VIDEO_MINUTES_EXHAUSTED' as const) : null, limits };
}

async function auditRender(
  tx: ClientBase,
  actor: Actor,
  input: { job: string; kind: RenderKind; project: string } & Record<string, unknown>,
) {
  const { job, project, ...changes } = input;
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: 'content.asset.upload',
    entity_type: 'content.media_job',
    entity_id: job,
    changes: { ...changes, video_project_id: project },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
}

export async function queueRender(
  tx: ClientBase,
  actor: Actor,
  input: { project: VideoProjectRow; kind: RenderKind },
) {
  const { project, kind } = input;
  const timeline = timelineSchema.parse(project.timeline);
  const duration = durationOf(timeline);
  const { refusal, limits } = await renderRefusal(tx, { ...project, timeline }, duration);
  if (refusal) return refusal;
  const short =
    kind === 'preview' ? Math.min(PREVIEW_SHORT, limits.max_resolution) : limits.max_resolution;
  const plan = planOf(timeline, { preset: project.preset, short });
  const params = { title: project.title, project_version: Number(project.version), plan };
  const { rows } = await tx.query<MediaJobRow>(
    `INSERT INTO cntn.media_job AS j (tenant_id, business_unit_id, video_project_id, kind, params,
       created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${JOB_COLUMNS}`,
    [
      project.tenant_id,
      project.business_unit_id,
      project.id,
      kind,
      JSON.stringify(params),
      actor.actorId,
    ],
  );
  const row = rows[0] as MediaJobRow;
  const { width, height } = plan;
  await auditRender(tx, actor, { job: row.id, kind, project: project.id, duration, width, height });
  return row;
}

export async function listRenders(db: Queryable, projectId: string) {
  const { rows } = await db.query<MediaJobRow>(
    `SELECT ${JOB_COLUMNS} FROM cntn.media_job j WHERE j.video_project_id = $1
      ORDER BY j.created_at DESC LIMIT 100`,
    [projectId],
  );
  return rows;
}
