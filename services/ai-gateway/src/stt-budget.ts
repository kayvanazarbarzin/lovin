// Speech-to-text budget (T-517): audio minutes per Jalali month (Tehran) per tenant, from
// `ai.stt_minutes_per_month` (default 0: refused). Usage is the sum of `audio_ms` on the tenant's
// trace rows this month. A job reserves its row before it runs, under a per-tenant advisory lock so
// parallel requests cannot overspend; a failed job's row is removed again (refund).
import { fromJalali, jalaliOf } from '@lavin/i18n';
import { readSttMinutes } from '@lavin/settings';
import type pg from 'pg';

type Queryable = Pick<pg.PoolClient, 'query'>;

/** The UTC instant the current Jalali month began in Tehran. */
export function monthStart(now = new Date()): Date {
  const today = jalaliOf(now);
  return fromJalali({ year: today.year, month: today.month, day: 1 });
}

async function usedMs(db: Queryable, tenantId: string) {
  const { rows } = await db.query<{ used: string }>(
    `SELECT coalesce(sum(audio_ms), 0) AS used FROM aiml.response_trace
      WHERE tenant_id = $1 AND audio_ms IS NOT NULL AND created_at >= $2`,
    [tenantId, monthStart()],
  );
  return Number(rows[0]?.used ?? 0);
}

/** What is left of this month's budget, in milliseconds of audio (≤ 0: nothing). */
export async function remainingMs(db: Queryable, tenantId: string) {
  const budgetMs = (await readSttMinutes(db, tenantId)) * 60_000;
  return budgetMs - (await usedMs(db, tenantId));
}

/** Reserves `audioMs` with a pending trace row; undefined when the budget does not cover it. */
export async function reserve(
  pool: pg.Pool,
  entry: { tenantId: string; correlationId: string; audioMs: number },
): Promise<string | undefined> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `stt:${entry.tenantId}`,
    ]);
    if ((await remainingMs(client, entry.tenantId)) < entry.audioMs) {
      await client.query('ROLLBACK');
      return undefined;
    }
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO aiml.response_trace (tenant_id, correlation_id, model_version, purpose, audio_ms)
       VALUES ($1, $2, 'pending', 'transcribe', $3) RETURNING id`,
      [entry.tenantId, entry.correlationId, entry.audioMs],
    );
    await client.query('COMMIT');
    return rows[0]?.id;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** The job is done: the reservation becomes the call's trace row. */
export async function settle(
  pool: pg.Pool,
  entry: { traceId: string; modelVersion: string; durationMs: number },
) {
  await pool.query(
    `UPDATE aiml.response_trace SET model_version = $2, duration_ms = $3 WHERE id = $1`,
    [entry.traceId, entry.modelVersion, Math.round(entry.durationMs)],
  );
}

/** The job failed: its reservation is given back. */
export async function refund(pool: pg.Pool, traceId: string) {
  await pool.query(`DELETE FROM aiml.response_trace WHERE id = $1 AND model_version = 'pending'`, [
    traceId,
  ]);
}
