// Quality drift (T-525, PRD EVL-008): per cohort (channel and purpose = prompt key), the mean
// score of the judged production samples answered in the recent window against the window before
// it (the baseline). A cohort drifts when both windows hold at least `min_samples` judged samples
// and the mean fell by `threshold` or more. The worker exports the drop as a metric, so the alert
// fires and resolves in Prometheus; the dashboard reads the same numbers.
import { scopeFilter, type Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { QualityDrift } from '@lavin/settings';
import { VIEW_RUN } from './runs.ts';

export interface DriftRow {
  channel: string;
  purpose: string | null;
  current_mean: number | null;
  current_samples: number;
  baseline_mean: number | null;
  baseline_samples: number;
  drop: number | null;
  drifting: boolean;
}

const DAY_MS = 86_400_000;

const SELECT = `SELECT ps.channel, ps.purpose,
       round(avg(ri.score) FILTER (WHERE ps.answered_at >= $2), 4)::float8 AS current_mean,
       count(*) FILTER (WHERE ps.answered_at >= $2)::int AS current_samples,
       round(avg(ri.score) FILTER (WHERE ps.answered_at < $2), 4)::float8 AS baseline_mean,
       count(*) FILTER (WHERE ps.answered_at < $2)::int AS baseline_samples
  FROM eval.production_sample ps
  JOIN eval.run r ON r.id = ps.run_id
  JOIN eval.suite s ON s.id = r.suite_id
  JOIN eval.test_case c ON c.suite_version_id = r.suite_version_id AND c.key = ps.id::text
  JOIN eval.run_item ri ON ri.run_id = r.id AND ri.case_id = c.id AND ri.status = 'done'
 WHERE ps.tenant_id = $1 AND ps.answered_at >= $3 AND ps.answered_at < $4`;
const GROUP = ' GROUP BY ps.channel, ps.purpose ORDER BY ps.channel, ps.purpose';

type Measured = Omit<DriftRow, 'drop' | 'drifting'>;

function judged(row: Measured, policy: QualityDrift): DriftRow {
  const enough =
    row.current_samples >= policy.min_samples && row.baseline_samples >= policy.min_samples;
  const drop =
    enough && row.current_mean !== null && row.baseline_mean !== null
      ? Math.round((row.baseline_mean - row.current_mean) * 10_000) / 10_000
      : null;
  return { ...row, drop, drifting: drop !== null && drop >= policy.threshold };
}

function windows(policy: QualityDrift, now: Date) {
  const split = new Date(now.getTime() - policy.window_days * DAY_MS);
  const start = new Date(split.getTime() - policy.baseline_days * DAY_MS);
  return { split, start, end: now };
}

/** Every cohort's drift over the tenant's samples (the worker's metric; no user scope). */
export async function tenantDrift(
  db: Queryable,
  input: { tenantId: string; policy: QualityDrift; now?: Date },
) {
  const { split, start, end } = windows(input.policy, input.now ?? new Date());
  const { rows } = await db.query<Measured>(SELECT + GROUP, [input.tenantId, split, start, end]);
  return rows.map((row) => judged(row, input.policy));
}

/** The cohorts' drift over the runs of suites in the caller's `eval.run.view` scope. */
export async function visibleDrift(db: Queryable, access: Access, policy: QualityDrift) {
  const { split, start, end } = windows(policy, new Date());
  const scope = scopeFilter(access, VIEW_RUN, {
    columns: { tenant: 's.tenant_id', businessUnit: 's.business_unit_id', owner: 's.owner_id' },
    firstParameter: 5,
  });
  const { rows } = await db.query<Measured>(`${SELECT} AND ${scope.text}${GROUP}`, [
    access.tenantId,
    split,
    start,
    end,
    ...scope.values,
  ]);
  return rows.map((row) => judged(row, policy));
}
