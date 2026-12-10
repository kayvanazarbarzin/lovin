// AI change releases (BPM-AI-CHANGE-01, T-407): rows of `aiml.prompt_release` and the audit row +
// `ai.release.changed.v1` event every status change writes in its transaction. A person's change
// names them; the process's own steps are actor `ai-release-process` (system).
import { randomUUID } from 'node:crypto';
import { scopeFilter, type Access } from '@lavin/authz';
import { createEvent, writeOutbox, type Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

export const RELEASE_PROCESS = 'BPM-AI-CHANGE-01';
/** `related_type` of the process's cards. */
export const RELEASE_CARD = 'ai_release';
export const RELEASE_CHANGED = 'ai.release.changed.v1';
export const PROCESS_ACTOR = 'ai-release-process';

export type ReleaseStatus =
  | 'evaluating'
  | 'awaiting_approval'
  | 'approved'
  | 'staged'
  | 'released'
  | 'rolled_back'
  | 'rejected';

export interface Monitor {
  window_seconds: number;
  min_answers: number;
  max_flag_rate: number;
  max_refusal_rate: number;
}

export interface ReleaseRow {
  id: string;
  tenant_id: string;
  prompt_key: string;
  candidate_id: string;
  previous_id: string | null;
  suite_id: string;
  eval_run_id: string;
  status: ReleaseStatus;
  stages: number[];
  stage: number;
  share: number;
  stage_started_at: Date | null;
  monitor: Monitor;
  pilot_team_id: string | null;
  process_instance_id: string | null;
  proposed_by: string;
  approved_by: string | null;
  reason: string | null;
  last_check: Record<string, unknown> | null;
  last_job_id: string | null;
  version: string;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `id, tenant_id, prompt_key, candidate_id, previous_id, suite_id, eval_run_id, status,
  stages, stage, share, stage_started_at, monitor, pilot_team_id, process_instance_id, proposed_by,
  approved_by, reason, last_check, last_job_id, version, created_at, updated_at`;

export async function findRelease(
  db: Queryable,
  input: { tenantId: string; id: string; lock?: boolean },
) {
  const { rows } = await db.query<ReleaseRow>(
    `SELECT ${COLUMNS} FROM aiml.prompt_release WHERE id = $1 AND tenant_id = $2
      ${input.lock ? 'FOR UPDATE' : ''}`,
    [input.id, input.tenantId],
  );
  return rows[0];
}

const visible = (access: Access) =>
  scopeFilter(access, 'ai.prompt.view', { columns: { tenant: 'tenant_id' }, firstParameter: 2 });

/** Releases the caller may see: the scope of `ai.prompt.view`, as for the prompt versions. */
export async function listReleases(db: Queryable, input: { access: Access; key?: string }) {
  const scope = visible(input.access);
  const { rows } = await db.query<ReleaseRow>(
    `SELECT ${COLUMNS} FROM aiml.prompt_release
      WHERE ($1::text IS NULL OR prompt_key = $1) AND ${scope.text}
      ORDER BY created_at DESC LIMIT 200`,
    [input.key ?? null, ...scope.values],
  );
  return rows;
}

export async function viewRelease(db: Queryable, input: { access: Access; id: string }) {
  const scope = visible(input.access);
  const { rows } = await db.query<ReleaseRow>(
    `SELECT ${COLUMNS} FROM aiml.prompt_release WHERE id = $1 AND ${scope.text}`,
    [input.id, ...scope.values],
  );
  return rows[0];
}

export async function insertRelease(
  tx: ClientBase,
  row: Pick<
    ReleaseRow,
    | 'tenant_id'
    | 'prompt_key'
    | 'candidate_id'
    | 'previous_id'
    | 'suite_id'
    | 'eval_run_id'
    | 'stages'
    | 'monitor'
    | 'pilot_team_id'
    | 'proposed_by'
  >,
) {
  const { rows } = await tx.query<ReleaseRow>(
    `INSERT INTO aiml.prompt_release (tenant_id, prompt_key, candidate_id, previous_id, suite_id,
       eval_run_id, stages, monitor, pilot_team_id, proposed_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${COLUMNS}`,
    [
      row.tenant_id,
      row.prompt_key,
      row.candidate_id,
      row.previous_id,
      row.suite_id,
      row.eval_run_id,
      row.stages,
      JSON.stringify(row.monitor),
      row.pilot_team_id,
      row.proposed_by,
    ],
  );
  return rows[0] as ReleaseRow;
}

export type ReleasePatch = Partial<
  Pick<
    ReleaseRow,
    | 'status'
    | 'stage'
    | 'share'
    | 'stage_started_at'
    | 'approved_by'
    | 'reason'
    | 'last_check'
    | 'last_job_id'
  >
>;

/** Applies the patch (only the keys given), bumps the version. */
export async function updateRelease(tx: ClientBase, id: string, patch: ReleasePatch) {
  const entries = Object.entries(patch);
  const sets = entries.map(([column], index) => `${column} = $${index + 2}`);
  const values = entries.map(([column, value]) =>
    column === 'last_check' && value !== null ? JSON.stringify(value) : value,
  );
  const { rows } = await tx.query<ReleaseRow>(
    `UPDATE aiml.prompt_release
        SET ${[...sets, 'version = version + 1', 'updated_at = now()'].join(', ')}
      WHERE id = $1 RETURNING ${COLUMNS}`,
    [id, ...values],
  );
  return rows[0] as ReleaseRow;
}

/** Who changed the release: a person (with their request's correlation id) or the process. */
export type ReleaseActor = { type: 'user'; id: string; correlationId: string } | { type: 'system' };

export async function recordRelease(
  tx: ClientBase,
  actor: ReleaseActor,
  input: { row: ReleaseRow; action: string; changes?: Record<string, string | number | null> },
) {
  const { row } = input;
  const correlationId = actor.type === 'user' ? actor.correlationId : randomUUID();
  const actorId = actor.type === 'user' ? actor.id : PROCESS_ACTOR;
  await writeAudit(tx, {
    tenant_id: row.tenant_id,
    actor_type: actor.type,
    actor_id: actorId,
    action: input.action,
    entity_type: 'ai.release',
    entity_id: row.id,
    changes: { status: row.status, share: row.share, ...input.changes },
    outcome: 'success',
    correlation_id: correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: row.tenant_id,
      event_type: RELEASE_CHANGED,
      schema_version: 1,
      aggregate_type: 'ai_release',
      aggregate_id: row.id,
      aggregate_version: Number(row.version),
      correlation_id: correlationId,
      actor: { type: actor.type === 'user' ? 'user' : 'service', id: actorId },
      payload: {
        release_id: row.id,
        prompt_key: row.prompt_key,
        candidate_id: row.candidate_id,
        status: row.status,
        share: row.share,
      },
    }),
  );
}
