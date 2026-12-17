// Video projects (T-555, ADR-013 §1; behind `feature.content.video_edit`). A project belongs to a
// business unit and is reached through the content asset scopes: viewing needs
// `content.asset.view` in its unit, creating and editing `content.asset.upload` (else "not
// found"). Every save replaces the title, preset and timeline at the expected `version` (If-Match)
// and is audited. A timeline may only use asset versions of the project's own unit that are not
// deleted, whose licence has not expired and whose kind fits the use, so an output never carries
// another unit's media. All sources together are at most MAX_SOURCE_BYTES: they are copied into
// the job directory.
import { scopeFilter, type Access } from '@lavin/authz';
import { normalizePersian } from '@lavin/i18n';
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { writeAudit } from '../audit/index.ts';
import type { Actor } from './assets.ts';
import { MAX_INPUT_BYTES } from './media-jobs.ts';
import {
  PRESETS,
  sourcesOf,
  timelineSchema,
  type Preset,
  type SourceRef,
  type Timeline,
} from './video-timeline.ts';

export const VIDEO_FEATURE = 'feature.content.video_edit' as const;
const MAX_SOURCE_BYTES = 4 * MAX_INPUT_BYTES;

export const projectBody = z.strictObject({
  title: z.string().trim().min(1).max(200).transform(normalizePersian),
  preset: z.enum(PRESETS),
  timeline: timelineSchema,
});
export const projectCreate = projectBody.extend({
  business_unit_id: z.guid(),
  timeline: timelineSchema.default({ tracks: [] }),
});
export type ProjectInput = z.infer<typeof projectBody>;

export interface VideoProjectRow {
  id: string;
  tenant_id: string;
  business_unit_id: string;
  owner_id: string;
  title: string;
  preset: Preset;
  timeline: Timeline;
  version: string;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `p.id, p.tenant_id, p.business_unit_id, p.owner_id, p.title, p.preset, p.timeline,
  p.version, p.created_at, p.updated_at`;

export async function findVideoProject(
  db: Queryable,
  access: Access,
  input: { id: string; permission: string; lock?: boolean },
) {
  const scope = scopeFilter(access, input.permission, {
    columns: { tenant: 'p.tenant_id', businessUnit: 'p.business_unit_id' },
    firstParameter: 2,
  });
  const { rows } = await db.query<VideoProjectRow>(
    `SELECT ${COLUMNS} FROM cntn.video_project p WHERE p.id = $1 AND ${scope.text}
      ${input.lock ? 'FOR UPDATE' : ''}`,
    [input.id, ...scope.values],
  );
  return rows[0];
}

/** The newest projects the caller may view, without their timelines. */
export async function listVideoProjects(db: Queryable, access: Access) {
  const scope = scopeFilter(access, 'content.asset.view', {
    columns: { tenant: 'p.tenant_id', businessUnit: 'p.business_unit_id' },
  });
  const { rows } = await db.query<VideoProjectRow>(
    `SELECT ${COLUMNS} FROM cntn.video_project p WHERE ${scope.text}
      ORDER BY p.updated_at DESC, p.id LIMIT 200`,
    scope.values,
  );
  return rows;
}

const FITS: Record<SourceRef['use'], string[]> = {
  clip: ['video'],
  image: ['image'],
  audio: ['audio', 'video'],
};

/** Why the timeline's sources may not be used in the unit, or null. */
export async function sourceRefusal(
  db: Queryable,
  input: { tenantId: string; businessUnitId: string; timeline: Timeline },
) {
  const refs = sourcesOf(input.timeline);
  if (refs.length === 0) return null;
  const { rows } = await db.query<{ id: string; kind: string; number: number; size_bytes: string }>(
    `SELECT a.id, a.kind, v.number, v.size_bytes FROM cntn.asset a
       JOIN cntn.asset_version v ON v.asset_id = a.id
      WHERE a.tenant_id = $1 AND a.business_unit_id = $2 AND a.deleted_at IS NULL
        AND coalesce(a.licence_expires_at > now(), true)
        AND (a.id, v.number) IN (SELECT * FROM unnest($3::uuid[], $4::int[]))`,
    [
      input.tenantId,
      input.businessUnitId,
      refs.map((ref) => ref.asset_id),
      refs.map((ref) => ref.version),
    ],
  );
  const found = new Map(rows.map((row) => [`${row.id}/${row.number}`, row]));
  for (const ref of refs) {
    const row = found.get(`${ref.asset_id}/${ref.version}`);
    if (!row || !FITS[ref.use].includes(row.kind)) return 'VIDEO_SOURCE_INVALID' as const;
    if (Number(row.size_bytes) > MAX_INPUT_BYTES) return 'MEDIA_TOO_LARGE' as const;
  }
  const total = rows.reduce((sum, row) => sum + Number(row.size_bytes), 0);
  return total > MAX_SOURCE_BYTES ? ('MEDIA_TOO_LARGE' as const) : null;
}

/** Where a project was made from (T-557: a script draft's version), kept in its audit row. */
export interface ProjectOrigin {
  draft_id: string;
  draft_version: number;
}

async function audit(
  tx: ClientBase,
  actor: Actor,
  input: { row: VideoProjectRow; created: boolean; origin?: ProjectOrigin | undefined },
) {
  const { row, created } = input;
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: 'content.asset.upload',
    entity_type: 'content.video_project',
    entity_id: row.id,
    changes: {
      created,
      version: Number(row.version),
      preset: row.preset,
      tracks: row.timeline.tracks.length,
      ...(input.origin ? { origin: input.origin } : {}),
    },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
}

export async function createVideoProject(
  tx: ClientBase,
  actor: Actor,
  input: ProjectInput & { business_unit_id: string; origin?: ProjectOrigin },
) {
  const tenantId = actor.access.tenantId;
  const where = { tenantId, businessUnitId: input.business_unit_id, timeline: input.timeline };
  const refusal = await sourceRefusal(tx, where);
  if (refusal) return refusal;
  const { rows } = await tx.query<VideoProjectRow>(
    `INSERT INTO cntn.video_project AS p (tenant_id, business_unit_id, owner_id, title, preset, timeline)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}`,
    [tenantId, input.business_unit_id, actor.actorId, input.title, input.preset, input.timeline],
  );
  const row = rows[0] as VideoProjectRow;
  await audit(tx, actor, { row, created: true, origin: input.origin });
  return row;
}

export type ProjectUpdate =
  | { kind: 'missing' }
  | { kind: 'stale' }
  | { kind: 'refused'; code: NonNullable<Awaited<ReturnType<typeof sourceRefusal>>> }
  | { kind: 'changed'; row: VideoProjectRow };

export async function updateVideoProject(
  tx: ClientBase,
  actor: Actor,
  input: { id: string; version: number; project: ProjectInput },
): Promise<ProjectUpdate> {
  const current = await findVideoProject(tx, actor.access, {
    id: input.id,
    permission: 'content.asset.upload',
    lock: true,
  });
  if (!current) return { kind: 'missing' };
  if (Number(current.version) !== input.version) return { kind: 'stale' };
  const { project } = input;
  const where = { tenantId: current.tenant_id, businessUnitId: current.business_unit_id };
  const refusal = await sourceRefusal(tx, { ...where, timeline: project.timeline });
  if (refusal) return { kind: 'refused', code: refusal };
  const { rows } = await tx.query<VideoProjectRow>(
    `UPDATE cntn.video_project AS p SET title = $2, preset = $3, timeline = $4,
       version = p.version + 1, updated_at = now() WHERE p.id = $1 RETURNING ${COLUMNS}`,
    [current.id, project.title, project.preset, project.timeline],
  );
  const row = rows[0] as VideoProjectRow;
  await audit(tx, actor, { row, created: false });
  return { kind: 'changed', row };
}
