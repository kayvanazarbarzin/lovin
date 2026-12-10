// EVAL runs (ADR-009 §1–2, PRD EVL-004, T-405): a run of one suite version under one rubric
// version against one target, worked by the eval-service, never inside an HTTP request. Reachable
// when its suite's business unit or owner is in the caller's scope for the permission; otherwise
// "not found". Every change the API makes writes audit + `eval.run.changed.v1` in its transaction.
import { scopeFilter, type Access } from '@lavin/authz';
import { createEvent, writeOutbox, type Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import type { Actor } from './changes.ts';

export const START = 'eval.run.start';
export const VIEW_RUN = 'eval.run.view';
export const CANCEL = 'eval.run.cancel';

export interface RunRow {
  id: string;
  suite_id: string;
  suite_version: number;
  rubric_version: number;
  target: { adapter: string; prompt_version_id?: string };
  status: string;
  stop_reason: string | null;
  budget: { tokens?: number; items?: number; seconds?: number };
  tokens_used: string;
  started_by: string;
  started_at: Date | null;
  finished_at: Date | null;
  created_at: Date;
  version: string;
  total: number;
  queued: number;
  running: number;
  done: number;
  failed: number;
  passed: number;
}

const COLUMNS = `r.id, r.suite_id, sv.number AS suite_version, rv.number AS rubric_version,
  r.target - 'answers' AS target, r.status, r.stop_reason, r.budget, r.tokens_used, r.started_by,
  r.started_at, r.finished_at, r.created_at, r.version,
  count(i.id)::int AS total,
  count(i.id) FILTER (WHERE i.status = 'queued')::int AS queued,
  count(i.id) FILTER (WHERE i.status = 'running')::int AS running,
  count(i.id) FILTER (WHERE i.status = 'done')::int AS done,
  count(i.id) FILTER (WHERE i.status = 'failed')::int AS failed,
  count(i.id) FILTER (WHERE i.status = 'done' AND i.outcome = 'pass')::int AS passed`;

/** The run with its progress, if its suite is in the caller's scope for `permission`. */
export async function findRun(
  db: Queryable,
  access: Access,
  input: { id: string; permission: string; lock?: boolean },
) {
  const scope = scopeFilter(access, input.permission, {
    columns: { tenant: 's.tenant_id', businessUnit: 's.business_unit_id', owner: 's.owner_id' },
    firstParameter: 2,
  });
  if (input.lock)
    await db.query(
      `SELECT 1 FROM eval.run r JOIN eval.suite s ON s.id = r.suite_id
        WHERE r.id = $1 AND ${scope.text} FOR UPDATE OF r`,
      [input.id, ...scope.values],
    );
  const { rows } = await db.query<RunRow>(
    `SELECT ${COLUMNS} FROM eval.run r JOIN eval.suite s ON s.id = r.suite_id
       JOIN eval.suite_version sv ON sv.id = r.suite_version_id
       JOIN eval.rubric_version rv ON rv.id = r.rubric_version_id
       LEFT JOIN eval.run_item i ON i.run_id = r.id
      WHERE r.id = $1 AND ${scope.text}
      GROUP BY r.id, sv.number, rv.number`,
    [input.id, ...scope.values],
  );
  return rows[0];
}

/** The newest runs of a suite whose scope the caller already checked. */
export async function listRuns(db: Queryable, suiteId: string) {
  const { rows } = await db.query<RunRow>(
    `SELECT ${COLUMNS} FROM eval.run r
       JOIN eval.suite_version sv ON sv.id = r.suite_version_id
       JOIN eval.rubric_version rv ON rv.id = r.rubric_version_id
       LEFT JOIN eval.run_item i ON i.run_id = r.id
      WHERE r.suite_id = $1
      GROUP BY r.id, sv.number, rv.number
      ORDER BY r.created_at DESC
      LIMIT 50`,
    [suiteId],
  );
  return rows;
}

export const toRunView = (row: RunRow) => ({
  id: row.id,
  suite_id: row.suite_id,
  suite_version: row.suite_version,
  rubric_version: row.rubric_version,
  target: row.target,
  status: row.status,
  stop_reason: row.stop_reason,
  budget: row.budget,
  tokens_used: Number(row.tokens_used),
  started_by: row.started_by,
  started_at: row.started_at,
  finished_at: row.finished_at,
  created_at: row.created_at,
  version: Number(row.version),
  progress: {
    total: row.total,
    queued: row.queued,
    running: row.running,
    done: row.done,
    failed: row.failed,
    passed: row.passed,
  },
});

interface RunChange {
  run: { id: string; suite_id: string; status: string; version: string };
  action: typeof START | typeof CANCEL;
  changes: Record<string, string | number>;
}

export async function recordRunChange(tx: ClientBase, actor: Actor, input: RunChange) {
  const { run } = input;
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: input.action,
    entity_type: 'eval.run',
    entity_id: run.id,
    changes: { status: run.status, ...input.changes },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: actor.access.tenantId,
      event_type: 'eval.run.changed.v1',
      schema_version: 1,
      aggregate_type: 'eval_run',
      aggregate_id: run.id,
      aggregate_version: Number(run.version),
      correlation_id: actor.correlationId,
      actor: { type: 'user', id: actor.actorId },
      payload: { run_id: run.id, suite_id: run.suite_id, status: run.status, stop_reason: null },
    }),
  );
}
