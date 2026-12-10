// The work queue (ADR-009 §2, T-405): rows with leases, no broker. A runner claims one item of a
// queued or running run with `FOR UPDATE SKIP LOCKED` and a lease; an item whose lease ran out is
// claimed again (at most 2 attempts per round, then it fails). Before each claim, finished runs are
// completed and runs over budget stop as `budget_exceeded`. Paused and cancelled runs are skipped.
// Every run status change the runner makes writes `eval.run.changed.v1` in its transaction.
import { createEvent, writeOutbox, type Queryable } from '@lavin/events';
import type pg from 'pg';
import { transaction } from './db.ts';

export const RUNNER_ID = 'lavin-eval-service';

export interface Claimed {
  id: string;
  tenant_id: string;
  run_id: string;
  case_id: string;
  round: number;
  attempt: number;
  lease_id: string;
}

interface RunChange {
  id: string;
  tenant_id: string;
  suite_id: string;
  status: string;
  stop_reason: string | null;
  version: string;
}

const CHANGED = 'RETURNING r.id, r.tenant_id, r.suite_id, r.status, r.stop_reason, r.version';

export async function recordRunChanges(db: Queryable, runs: RunChange[], correlationId: string) {
  for (const run of runs)
    await writeOutbox(
      db,
      createEvent({
        tenant_id: run.tenant_id,
        event_type: 'eval.run.changed.v1',
        schema_version: 1,
        aggregate_type: 'eval_run',
        aggregate_id: run.id,
        aggregate_version: Number(run.version),
        correlation_id: correlationId,
        actor: { type: 'service', id: RUNNER_ID },
        payload: {
          run_id: run.id,
          suite_id: run.suite_id,
          status: run.status,
          stop_reason: run.stop_reason,
        },
      }),
    );
}

const FAIL_ABANDONED = `UPDATE eval.run_item SET status = 'failed', error_code = 'ATTEMPTS_EXHAUSTED',
    lease_id = NULL, lease_until = NULL, finished_at = now()
  WHERE status = 'running' AND lease_until < now() AND attempt >= 2`;

const COMPLETE = `UPDATE eval.run r SET status = 'completed', finished_at = now(),
    version = version + 1, updated_at = now()
  WHERE r.status = 'running' AND NOT EXISTS (SELECT 1 FROM eval.run_item i
    WHERE i.run_id = r.id AND i.status IN ('queued', 'running')) ${CHANGED}`;

const OVER_BUDGET = `UPDATE eval.run r SET status = 'budget_exceeded', stop_reason = s.reason,
    finished_at = now(), version = r.version + 1, updated_at = now()
  FROM (SELECT b.id, CASE
      WHEN b.budget ? 'tokens' AND b.tokens_used >= (b.budget->>'tokens')::bigint THEN 'tokens'
      WHEN b.budget ? 'items' AND (SELECT count(*) FROM eval.run_item i WHERE i.run_id = b.id
        AND i.status IN ('done', 'failed')) >= (b.budget->>'items')::int THEN 'items'
      WHEN b.budget ? 'seconds' AND b.started_at
        + make_interval(secs => (b.budget->>'seconds')::int) <= now() THEN 'seconds'
    END AS reason FROM eval.run b WHERE b.status = 'running') s
  WHERE r.id = s.id AND s.reason IS NOT NULL ${CHANGED}`;

/** Fails abandoned items, completes finished runs, then stops runs over budget. */
export function sweep(pool: pg.Pool, correlationId: string) {
  return transaction(pool, async (tx) => {
    await tx.query(FAIL_ABANDONED);
    const completed = await tx.query<RunChange>(COMPLETE);
    const stopped = await tx.query<RunChange>(OVER_BUDGET);
    await recordRunChanges(tx, [...completed.rows, ...stopped.rows], correlationId);
  });
}

const CLAIM = `WITH next AS (
    SELECT i.id FROM eval.run_item i JOIN eval.run r ON r.id = i.run_id
     WHERE r.status IN ('queued', 'running')
       AND (i.status = 'queued' OR (i.status = 'running' AND i.lease_until < now() AND i.attempt < 2))
     ORDER BY r.created_at, i.ordinal
     LIMIT 1 FOR UPDATE OF i SKIP LOCKED)
  UPDATE eval.run_item i SET status = 'running', attempt = i.attempt + 1,
      lease_id = gen_random_uuid(), lease_until = now() + make_interval(secs => $1)
    FROM next WHERE i.id = next.id
  RETURNING i.id, i.tenant_id, i.run_id, i.case_id, i.round, i.attempt, i.lease_id`;

const START = `UPDATE eval.run r SET status = 'running', started_at = coalesce(started_at, now()),
    version = version + 1, updated_at = now()
  WHERE r.id = $1 AND r.status = 'queued' ${CHANGED}`;

/** The next item to run with a fresh lease, or undefined when nothing is waiting. */
export function claim(pool: pg.Pool, input: { leaseSeconds: number; correlationId: string }) {
  return transaction(pool, async (tx) => {
    const item = (await tx.query<Claimed>(CLAIM, [input.leaseSeconds])).rows[0];
    if (!item) return undefined;
    const started = await tx.query<RunChange>(START, [item.run_id]);
    await recordRunChanges(tx, started.rows, input.correlationId);
    return item;
  });
}

/** Keeps the lease alive while the item is worked on; false once another runner holds it. */
export async function renewLease(db: Queryable, item: Claimed, leaseSeconds: number) {
  const { rowCount } = await db.query(
    `UPDATE eval.run_item SET lease_until = now() + make_interval(secs => $3)
      WHERE id = $1 AND lease_id = $2 AND status = 'running'`,
    [item.id, item.lease_id, leaseSeconds],
  );
  return rowCount === 1;
}
