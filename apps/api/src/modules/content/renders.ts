// Render jobs (T-317): the API queues a row (draft version + template version + canvas) and the
// worker claims it (`FOR UPDATE SKIP LOCKED`, so several workers never take the same job; a job
// left `running` by a crashed worker is taken again after RUNNING_TIMEOUT), stores the files and
// finishes it. Every status change writes `content.render.changed.v1`.
import { randomUUID } from 'node:crypto';
import { createEvent, writeOutbox, type Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import type { Actor } from './assets.ts';
import { EDIT, recordContent } from './content-record.ts';
import type { DraftRow } from './drafts.ts';
import type { TemplateKind } from './template-schema.ts';
import type { TemplateRow } from './templates.ts';

export type RenderStatus = 'queued' | 'running' | 'done' | 'failed';
export type RenderError = 'TEXT_OUTSIDE_SAFE_AREA' | 'RENDER_FAILED';

export interface RenderFile {
  number: number;
  object_key: string;
  media_type: string;
  width: number | null;
  height: number | null;
  size: number;
}

export interface RenderRow {
  id: string;
  tenant_id: string;
  business_unit_id: string;
  draft_id: string;
  version_number: number;
  template_id: string;
  template_version: number;
  kind: TemplateKind;
  format: Record<string, unknown>;
  status: RenderStatus;
  error: RenderError | null;
  files: RenderFile[];
  attempts: number;
  requested_by: string;
  version: string;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `r.id, r.tenant_id, r.business_unit_id, r.draft_id, r.version_number, r.template_id,
  r.template_version, r.kind, r.format, r.status, r.error, r.files, r.attempts, r.requested_by,
  r.version, r.created_at, r.updated_at`;
export const RENDER_CHANGED = 'content.render.changed.v1';
const RUNNING_TIMEOUT = '10 minutes';

const payloadOf = (row: RenderRow) => ({
  render_id: row.id,
  draft_id: row.draft_id,
  version_number: row.version_number,
  template_id: row.template_id,
  template_version: row.template_version,
  kind: row.kind,
  status: row.status,
  error: row.error,
  files: row.files.length,
});

export interface NewRender {
  draft: DraftRow;
  template: TemplateRow;
  canvas: Record<string, unknown>;
}

/** Queues the render of the draft's current version with the template's current layout. */
export async function queueRender(tx: ClientBase, actor: Actor, input: NewRender) {
  const { draft, template } = input;
  const { rows } = await tx.query<RenderRow>(
    `INSERT INTO cntn.render AS r (tenant_id, business_unit_id, draft_id, version_number,
       template_id, template_version, kind, format, requested_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${COLUMNS}`,
    [
      ...[actor.access.tenantId, draft.business_unit_id, draft.id, draft.current_version],
      ...[template.id, template.current_version, template.kind, JSON.stringify(input.canvas)],
      actor.actorId,
    ],
  );
  const render = rows[0];
  if (!render) throw new Error('render not queued');
  await recordContent(tx, actor, {
    ...{ entity: 'render', id: render.id, version: 1, action: EDIT },
    changes: { render: render.kind, template_id: template.id, draft_id: draft.id },
    payload: payloadOf(render),
  });
  return render;
}

export async function listRenders(db: Queryable, draftId: string) {
  const { rows } = await db.query<RenderRow>(
    `SELECT ${COLUMNS} FROM cntn.render r WHERE r.draft_id = $1
      ORDER BY r.created_at DESC, r.id LIMIT 100`,
    [draftId],
  );
  return rows;
}

export async function findRender(db: Queryable, id: string) {
  const { rows } = await db.query<RenderRow>(
    `SELECT ${COLUMNS} FROM cntn.render r WHERE r.id = $1`,
    [id],
  );
  return rows[0];
}

/** Takes the oldest waiting job of the tenant (or one a crashed worker left running). */
export async function claimRender(db: Queryable, tenantId: string) {
  const { rows } = await db.query<RenderRow>(
    `UPDATE cntn.render AS r SET status = 'running', attempts = r.attempts + 1,
       version = r.version + 1, updated_at = now()
      WHERE r.id = (SELECT id FROM cntn.render
         WHERE tenant_id = $1 AND (status = 'queued'
           OR (status = 'running' AND updated_at < now() - $2::interval))
         ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING ${COLUMNS}`,
    [tenantId, RUNNING_TIMEOUT],
  );
  return rows[0];
}

export type Finish =
  | { status: 'done'; files: RenderFile[] }
  | { status: 'failed'; error: RenderError }
  | { status: 'queued' };

/** Ends (or re-queues) a claimed job and announces it, in one transaction. */
export async function finishRender(tx: ClientBase, render: RenderRow, finish: Finish) {
  const files = finish.status === 'done' ? finish.files : [];
  const error = finish.status === 'failed' ? finish.error : null;
  const { rows } = await tx.query<RenderRow>(
    `UPDATE cntn.render AS r SET status = $2, error = $3, files = $4, version = r.version + 1,
       updated_at = now() WHERE r.id = $1 AND r.status = 'running' AND r.version = $5
      RETURNING ${COLUMNS}`,
    [render.id, finish.status, error, JSON.stringify(files), render.version],
  );
  const row = rows[0];
  if (!row) return undefined; // taken over by another worker after a timeout
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: row.tenant_id,
      event_type: RENDER_CHANGED,
      schema_version: 1,
      aggregate_type: 'render',
      aggregate_id: row.id,
      aggregate_version: Number(row.version),
      correlation_id: randomUUID(),
      actor: { type: 'service', id: 'content-render' },
      payload: payloadOf(row),
    }),
  );
  return row;
}
