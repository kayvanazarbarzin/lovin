// Run reads for the EVAL UI (T-410): a run's gate verdict (the same fail-closed report as prompt
// activation and `pnpm eval:gate`) with its failed items, and the labelling queue — the finished
// items with their conversation, expected behaviour, answer, judge scores and newest labels. The
// queue carries answer text, so it needs the label permission (`eval.suite.edit`), not just view.
import type { Access } from '@lavin/authz';
import { loadRunGate, rubricSchema } from '@lavin/eval-service';
import type { Queryable } from '@lavin/events';
import { JUDGES, LABEL } from './labels.ts';
import { findRun, VIEW_RUN } from './runs.ts';

const FAILURES = `
  SELECT i.id AS item_id, i.ordinal, c.key AS case_key, i.status, i.outcome, i.critical,
         i.error_code,
         coalesce(jsonb_object_agg(j.judge, j.score) FILTER (WHERE j.status = 'scored'), '{}')
           AS scores
    FROM eval.run_item i JOIN eval.test_case c ON c.id = i.case_id
    LEFT JOIN eval.judgement j ON j.run_item_id = i.id AND j.round = i.round
   WHERE i.run_id = $1
     AND (i.status = 'failed' OR (i.status = 'done' AND i.outcome IS DISTINCT FROM 'pass'))
   GROUP BY i.id, c.key
   ORDER BY i.ordinal
   LIMIT 500`;

/** The gate verdict and failures of a run the caller may view; undefined when out of scope. */
export async function runReport(db: Queryable, access: Access, runId: string) {
  const run = await findRun(db, access, { id: runId, permission: VIEW_RUN });
  if (!run) return undefined;
  const gate = await loadRunGate(db, { runId: run.id, tenantId: access.tenantId });
  if (!gate) return undefined;
  const { report } = gate;
  const failures = await db.query(FAILURES, [run.id]);
  return {
    run_id: run.id,
    baseline_run_id: gate.baselineRunId,
    gate: {
      passed: report.passed,
      reasons: report.reasons,
      cases: report.cases,
      min_cases: report.minCases,
      tolerance: report.tolerance,
      judges: report.judges,
    },
    failures: failures.rows,
  };
}

const QUEUE = `
  SELECT i.id AS item_id, i.ordinal, c.key AS case_key, i.status, i.outcome, c.turns, c.expected,
         i.answer->>'text' AS answer,
         coalesce((SELECT jsonb_object_agg(j.judge, j.score) FROM eval.judgement j
                    WHERE j.run_item_id = i.id AND j.round = i.round AND j.status = 'scored'),
                  '{}') AS scores,
         coalesce((SELECT jsonb_agg(jsonb_build_object('judge', l.judge, 'verdict', l.verdict,
                                                       'score', l.score) ORDER BY l.judge)
                     FROM (SELECT DISTINCT ON (judge) judge, verdict, score FROM eval.label
                            WHERE run_item_id = i.id
                            ORDER BY judge, created_at DESC, id DESC) l),
                  '[]') AS labels
    FROM eval.run_item i JOIN eval.test_case c ON c.id = i.case_id
   WHERE i.run_id = $1 AND i.status IN ('done', 'failed')
   ORDER BY i.ordinal`;

/** The labelling queue of a run the caller may label; undefined when out of scope. */
export async function labelQueue(db: Queryable, access: Access, runId: string) {
  const run = await findRun(db, access, { id: runId, permission: LABEL });
  if (!run) return undefined;
  const rubric = await db.query<{ rubric: unknown }>(
    `SELECT rv.rubric FROM eval.run r JOIN eval.rubric_version rv ON rv.id = r.rubric_version_id
      WHERE r.id = $1`,
    [run.id],
  );
  const parsed = rubricSchema.safeParse(rubric.rows[0]?.rubric);
  const judges = JUDGES.filter((judge) => parsed.success && parsed.data.judges[judge]);
  const { rows } = await db.query(QUEUE, [run.id]);
  return { run_id: run.id, judges, items: rows };
}
