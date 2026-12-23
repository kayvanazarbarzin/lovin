// Seeds for the timelines of dialed calls (T-605, T-608, T-609): dial requests as the API stores them
// and the recorded call as the cti-gateway stores it, with the legs that rang.
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

export interface Leg {
  extension: string;
  disposition: string;
  /** Seconds after the call started. */
  rang: number;
  answered?: number;
}

/** The asking agent's phone, answered. */
export const AGENT: Leg = { extension: '101', disposition: 'answered', rang: 0, answered: 2 };
export const customer = (disposition: string, rang = 3, answered?: number): Leg => ({
  extension: '09121234567',
  disposition,
  rang,
  ...(answered === undefined ? {} : { answered }),
});

interface DialRow {
  by: string;
  related: [type: string, id: string];
  status: string;
  requestedAt: string;
  dueAt?: string;
}

interface CallState {
  running?: boolean;
  estimated?: boolean;
  tenantId?: string;
  connectionId?: string;
}

const START = `'2026-01-01T09:00:00Z'::timestamptz`;

async function insertedId(pool: Pool, sql: string, values: unknown[]) {
  return String((await pool.query<{ id: string }>(`${sql} RETURNING id`, values)).rows[0]?.id);
}

interface RecordedCall extends CallState {
  tenantId: string;
  connectionId: string;
  requestId: string;
}

/** The recorded call of a dial request: it took 60 seconds unless it is still running. */
async function recordCall(pool: Pool, call: RecordedCall, legs: Leg[]) {
  const answered = legs.some((leg) => leg.answered !== undefined);
  const callId = await insertedId(
    pool,
    `INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, started_at,
       answered_at, ended_at, end_estimated, disposition)
     VALUES ($1, $2, $3, 'internal', ${START}, CASE WHEN $4 THEN ${START} END,
       CASE WHEN $5 THEN NULL ELSE ${START} + interval '60 seconds' END, $6, 'answered')`,
    [
      ...[call.tenantId, call.connectionId, call.requestId],
      ...[answered, call.running ?? false, call.estimated ?? false],
    ],
  );
  for (const leg of legs)
    await pool.query(
      `INSERT INTO call.leg (call_id, uniqueid, extension, disposition, ringing_at, answered_at)
       VALUES ($1, $2, $3, $4, ${START} + make_interval(secs => $5),
         ${START} + make_interval(secs => $6))`,
      [callId, randomUUID(), leg.extension, leg.disposition, leg.rang, leg.answered ?? null],
    );
}

/** Seeds on one PBX connection of `tenant`. */
export async function dialedCalls(pool: Pool, tenant: string) {
  const pbx = (name: string) =>
    insertedId(
      pool,
      `INSERT INTO call.pbx_connection (tenant_id, name, host, port, status)
       VALUES ($1, $2, 'pbx.internal', 5038, 'connected')`,
      [tenant, name],
    );
  const connectionId = await pbx('Dialed calls PBX');

  /** One dial request as POST /cti/calls/dial or /cti/calls/scheduled would store it. */
  const dial = (row: DialRow) =>
    insertedId(
      pool,
      `INSERT INTO call.dial_request (tenant_id, requested_by, idempotency_key, connection_id,
         extension, number, related_type, related_id, status, requested_at, due_at)
       VALUES ($1, $2, $3, $4, '101', '+989121234567', $5, $6, $7, $8, $9)`,
      [
        ...[tenant, row.by, randomUUID(), connectionId, ...row.related],
        ...[row.status, row.requestedAt, row.dueAt ?? null],
      ],
    );

  const record = (requestId: string, legs: Leg[], how: CallState = {}) =>
    recordCall(pool, { tenantId: tenant, connectionId, ...how, requestId }, legs);

  async function forget() {
    await pool.query('DELETE FROM call.leg');
    await pool.query('DELETE FROM call.call');
  }

  return { pbx, dial, record, forget };
}
