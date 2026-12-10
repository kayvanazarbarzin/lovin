// The run log `logs.backup_run` (T-413): every base backup and file snapshot, with its outcome.
import type pg from 'pg';

export type RunKind = 'database' | 'files';
export type RunType = 'full' | 'incr' | 'snapshot';
export type RunResult = { ok: true; label: string; size: number } | { ok: false; error: string };

export async function startRun(
  pool: pg.Pool,
  input: { kind: RunKind; type: RunType; target: string },
) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO logs.backup_run (kind, backup_type, target) VALUES ($1, $2, $3) RETURNING id`,
    [input.kind, input.type, input.target],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error('backup run not recorded');
  return id;
}

export async function finishRun(pool: pg.Pool, id: string, result: RunResult) {
  await pool.query(
    `UPDATE logs.backup_run SET status = $2, label = $3, size_bytes = $4, error = $5,
            finished_at = clock_timestamp()
      WHERE id = $1`,
    result.ok
      ? [id, 'succeeded', result.label, result.size, null]
      : [id, 'failed', null, null, result.error.slice(-1000)],
  );
}

/** Runs left `running` by a stopped agent did not finish. */
export async function abandonRuns(pool: pg.Pool) {
  await pool.query(
    `UPDATE logs.backup_run SET status = 'failed', error = 'agent stopped during the run',
            finished_at = clock_timestamp()
      WHERE status = 'running'`,
  );
}

export interface History {
  lastSuccessAt: Date | null;
  lastAttemptAt: Date | null;
  /** Successful base backups since the newest successful full; null without a full. */
  sinceFull: number | null;
}

/** Base backup history of one target folder. Counted in SQL: started_at has microseconds, which a
 * JavaScript Date passed back as a parameter would cut, counting the full backup itself. */
export async function databaseHistory(pool: pg.Pool, target: string): Promise<History> {
  const { rows } = await pool.query<{
    success: Date | null;
    attempt: Date | null;
    since_full: number | null;
  }>(
    `WITH run AS (SELECT status, backup_type, started_at FROM logs.backup_run
                   WHERE kind = 'database' AND target = $1),
          last_full AS (SELECT max(started_at) AS at FROM run
                    WHERE status = 'succeeded' AND backup_type = 'full')
     SELECT (SELECT max(started_at) FROM run WHERE status = 'succeeded') AS success,
            (SELECT max(started_at) FROM run) AS attempt,
            CASE WHEN (SELECT at FROM last_full) IS NOT NULL THEN
              (SELECT count(*)::int FROM run, last_full
                WHERE run.status = 'succeeded' AND run.started_at > last_full.at) END AS since_full`,
    [target],
  );
  const row = rows[0];
  return {
    lastSuccessAt: row?.success ?? null,
    lastAttemptAt: row?.attempt ?? null,
    sinceFull: row?.since_full ?? null,
  };
}
