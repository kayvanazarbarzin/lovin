// The stopping rule of an A/B experiment (T-510): a running experiment stops when every arm has
// its minimum sample of exposures (then the z-test decides) or when its maximum duration passes
// first (no winner). A stop by hand evaluates when the sample is reached, else ends with no winner.
// The result is written once with the stop and never changes; the stop writes an audit row and
// `marketing.experiment.stopped.v1` in the same transaction. Counts are unique subjects.
import type { Queryable } from '@lavin/events';
import type { ClientBase, Pool } from 'pg';
import { transaction } from '../../db.ts';
import { evaluate, sampleReached, type Arm } from './experiment-stats.ts';
import { COLUMNS, type ExperimentRow } from './experiments.ts';
import { json, recordChange, recordSystemChange, type Actor } from './records.ts';

type Reason = 'sample_reached' | 'max_duration' | 'manual';
const DAY_MS = 86_400_000;
const pickCounts = (row: { exposures: number; conversions: number }) => ({
  exposures: row.exposures,
  conversions: row.conversions,
});

export async function armsOf(db: Queryable, experimentId: string) {
  const { rows } = await db.query<{
    key: string;
    is_baseline: boolean;
    exposures: number;
    conversions: number;
  }>(
    `SELECT v.key, v.is_baseline, count(e.subject_hash)::int AS exposures,
            count(e.converted_at)::int AS conversions
       FROM mktg.experiment_variant v
       LEFT JOIN mktg.experiment_exposure e
         ON e.experiment_id = v.experiment_id AND e.variant_id = v.id
      WHERE v.experiment_id = $1 GROUP BY v.key, v.is_baseline ORDER BY v.key`,
    [experimentId],
  );
  return rows.map((row): Arm => ({ key: row.key, baseline: row.is_baseline, ...pickCounts(row) }));
}

/** Why a running experiment must stop now, or null. */
export function dueReason(row: ExperimentRow, arms: Arm[], now: Date): Reason | null {
  if (row.status !== 'running' || !row.started_at) return null;
  if (sampleReached(arms, row.min_sample)) return 'sample_reached';
  const end = row.started_at.getTime() + row.max_days * DAY_MS;
  return now.getTime() >= end ? 'max_duration' : null;
}

/** The locked result: the z-test once the sample is reached, else no winner. */
export function resultOf(row: ExperimentRow, arms: Arm[], reason: Reason) {
  const significance = Number(row.significance);
  const evaluated = sampleReached(arms, row.min_sample) ? evaluate(arms, significance) : null;
  const result = evaluated ?? {
    ...evaluate(arms, significance),
    decision: 'no_winner' as const,
    winner: null,
    comparisons: [],
  };
  return { ...result, reason };
}

async function writeStop(tx: ClientBase, row: ExperimentRow, reason: Reason) {
  const result = resultOf(row, await armsOf(tx, row.id), reason);
  const { rows } = await tx.query<ExperimentRow>(
    `UPDATE mktg.experiment AS x SET status = 'stopped', stopped_at = now(), stop_reason = $2,
       result = $3, updated_at = now(), version = x.version + 1
      WHERE x.id = $1 AND x.status = 'running' RETURNING ${COLUMNS}`,
    [row.id, reason, json(result)],
  );
  const stopped = rows[0] as ExperimentRow;
  const change = {
    entity: 'experiment' as const,
    kind: 'stopped' as const,
    id: row.id,
    version: Number(stopped.version),
    payload: {
      experiment_id: row.id,
      campaign_id: row.campaign_id,
      reason,
      decision: result.decision,
      winner: result.winner,
    },
    changes: { status: 'stopped' },
  };
  return { stopped, change };
}

/** Stops the experiment if the rule says so (system actor). */
export async function stopIfDue(pool: Pool, experimentId: string, now = new Date()) {
  return transaction(pool, async (tx) => {
    const { rows } = await tx.query<ExperimentRow>(
      `SELECT ${COLUMNS} FROM mktg.experiment x WHERE x.id = $1 FOR UPDATE`,
      [experimentId],
    );
    const row = rows[0];
    if (!row) return null;
    const reason = dueReason(row, await armsOf(tx, row.id), now);
    if (!reason) return null;
    const { stopped, change } = await writeStop(tx, row, reason);
    await recordSystemChange(tx, {
      ...change,
      tenantId: row.tenant_id,
      actorId: 'experiment-rule',
      action: 'marketing.experiment.stop',
    });
    return stopped;
  });
}

/** A stop by hand (the row locked by the caller); the rule's reason wins when it is already due. */
export async function stopByHand(tx: ClientBase, actor: Actor, row: ExperimentRow) {
  if (row.status !== 'running') return 'not_running' as const;
  const reason = dueReason(row, await armsOf(tx, row.id), new Date()) ?? 'manual';
  const { stopped, change } = await writeStop(tx, row, reason);
  await recordChange(tx, actor, { ...change, action: 'marketing.campaign.edit' });
  return stopped;
}

/** The worker's sweep: running experiments past their maximum duration. */
export async function stopDueExperiments(pool: Pool, now = new Date()) {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM mktg.experiment
      WHERE status = 'running' AND started_at + make_interval(days => max_days) <= $1`,
    [now],
  );
  let stopped = 0;
  for (const row of rows) if (await stopIfDue(pool, row.id, now)) stopped += 1;
  return stopped;
}
