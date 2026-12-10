// A stored run's gate (T-406): its items (latest round's judge scores), its rubric version and the
// suite's current baseline (newest `eval.baseline` row). Shared by the API (prompt activation,
// baseline approval) and `pnpm eval:gate --run`.
import type { Queryable } from '@lavin/events';
import { evaluateGate, judgeMeans, type GateItem, type GateReport } from './gate.ts';
import { rubricSchema } from './rubric.ts';

export interface RunGate {
  run: { id: string; tenant_id: string; suite_id: string; status: string; started_by: string };
  baselineRunId: string | null;
  report: GateReport;
}

async function itemsOf(db: Queryable, runId: string) {
  const { rows } = await db.query<GateItem>(
    `SELECT i.status, i.critical,
            coalesce(jsonb_object_agg(j.judge, j.score) FILTER (WHERE j.status = 'scored'), '{}')
              AS scores
       FROM eval.run_item i
       LEFT JOIN eval.judgement j ON j.run_item_id = i.id AND j.round = i.round
      WHERE i.run_id = $1
      GROUP BY i.id`,
    [runId],
  );
  return rows;
}

/** The run's gate report, or null when the run does not exist (in `tenantId`, when given). */
export async function loadRunGate(
  db: Queryable,
  input: { runId: string; tenantId: string | null },
): Promise<RunGate | null> {
  const { rows } = await db.query<RunGate['run'] & { rubric: unknown }>(
    `SELECT r.id, r.tenant_id, r.suite_id, r.status, r.started_by, rv.rubric
       FROM eval.run r JOIN eval.rubric_version rv ON rv.id = r.rubric_version_id
      WHERE r.id = $1 AND ($2::uuid IS NULL OR r.tenant_id = $2)`,
    [input.runId, input.tenantId],
  );
  const found = rows[0];
  if (!found) return null;
  const { rubric, ...run } = found;
  const baseline = await db.query<{ run_id: string }>(
    `SELECT run_id FROM eval.baseline WHERE tenant_id = $1 AND suite_id = $2
      ORDER BY created_at DESC, id LIMIT 1`,
    [run.tenant_id, run.suite_id],
  );
  const baselineRunId = baseline.rows[0]?.run_id ?? null;
  const report = evaluateGate({
    // stored rubric versions were validated when saved; a broken one is an invariant violation
    rubric: rubricSchema.parse(rubric),
    items: await itemsOf(db, run.id),
    baseline: baselineRunId ? judgeMeans(await itemsOf(db, baselineRunId)) : null,
  });
  return { run, baselineRunId, report };
}
