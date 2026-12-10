// Suite baselines (ADR-009 §5, PRD EVL-005, T-406): the approved run the regression gate compares
// against. Approving needs `eval.release.approve` (sensitive) by someone other than the run's
// starter; the run must belong to the suite, be completed, and pass the gate's own checks (every
// item done, no critical failure, enough cases); a drop against the previous baseline does not block
// a deliberate new one. Append-only: audit + `eval.baseline.approved.v1` in the same transaction.
import { loadRunGate, type GateReason } from '@lavin/eval-service';
import { createEvent, writeOutbox, type Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import type { Actor } from './changes.ts';
import { findSuite } from './suites.ts';

export const APPROVE = 'eval.release.approve';

export interface BaselineRow {
  id: string;
  suite_id: string;
  run_id: string;
  approved_by: string;
  note: string;
  created_at: Date;
}

export type BaselineRefusal =
  | { status: 404 }
  | { status: 409 | 422; code: string; errors?: { path: string; message: string }[] };

const COLUMNS = 'id, suite_id, run_id, approved_by, note, created_at';
const BLOCKING = new Set<GateReason>([
  'ITEMS_UNFINISHED',
  'ITEMS_FAILED',
  'CRITICAL_FAILURE',
  'TOO_FEW_CASES',
]);

export async function currentBaseline(db: Queryable, input: { tenantId: string; suiteId: string }) {
  const { rows } = await db.query<BaselineRow>(
    `SELECT ${COLUMNS} FROM eval.baseline WHERE tenant_id = $1 AND suite_id = $2
      ORDER BY created_at DESC, id LIMIT 1`,
    [input.tenantId, input.suiteId],
  );
  return rows[0];
}

async function record(tx: ClientBase, actor: Actor, baseline: BaselineRow) {
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: APPROVE,
    entity_type: 'eval.suite',
    entity_id: baseline.suite_id,
    changes: { run_id: baseline.run_id },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: actor.access.tenantId,
      event_type: 'eval.baseline.approved.v1',
      schema_version: 1,
      aggregate_type: 'eval_baseline',
      aggregate_id: baseline.id,
      aggregate_version: 1,
      correlation_id: actor.correlationId,
      actor: { type: 'user', id: actor.actorId },
      payload: { baseline_id: baseline.id, suite_id: baseline.suite_id, run_id: baseline.run_id },
    }),
  );
}

export async function approveBaseline(
  tx: ClientBase,
  actor: Actor,
  input: { suiteId: string; runId: string; note: string },
): Promise<{ baseline: BaselineRow } | BaselineRefusal> {
  const suite = await findSuite(tx, actor.access, {
    id: input.suiteId,
    permission: APPROVE,
    lock: true,
  });
  if (!suite) return { status: 404 };
  const tenantId = actor.access.tenantId;
  const gate = await loadRunGate(tx, { runId: input.runId, tenantId });
  if (!gate || gate.run.suite_id !== suite.id) return { status: 422, code: 'UNKNOWN_RUN' };
  if (gate.run.started_by === actor.actorId)
    return { status: 409, code: 'SECOND_APPROVER_REQUIRED' };
  if (gate.run.status !== 'completed') return { status: 409, code: 'RUN_NOT_COMPLETED' };
  const blocking = gate.report.reasons.filter((reason) => BLOCKING.has(reason.code));
  if (blocking.length) {
    const errors = blocking.map((reason) => ({ path: '/run_id', message: reason.code }));
    return { status: 409, code: 'BASELINE_RUN_NOT_PASSING', errors };
  }
  const { rows } = await tx.query<BaselineRow>(
    `INSERT INTO eval.baseline (tenant_id, suite_id, run_id, approved_by, note)
     VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
    [tenantId, suite.id, input.runId, actor.actorId, input.note],
  );
  const baseline = rows[0] as BaselineRow;
  await record(tx, actor, baseline);
  return { baseline };
}
