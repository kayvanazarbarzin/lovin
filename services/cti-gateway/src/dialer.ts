// Click-to-call (T-216, ADR-005 §CTI 3): dial requests recorded by the API are claimed here and
// originated through the connection's control account. A claim moves the row to `dialing` under
// `FOR UPDATE SKIP LOCKED`, so two gateways never dial one request: at most once, never twice. A
// request nobody picked up within DIAL_TTL_SECONDS expires instead of ringing an agent much later;
// the claim itself skips such a request too, so one that turns stale between the two statements
// (or is written already stale) is never dialed.
// A scheduled call (T-520) is the same row with `due_at`: it is claimed once that time has come, and
// its TTL counts from then. The request id goes with the originate, so on Asterisk the call's
// linkedid is the request id and the recorded call takes the request's record (T-606, `store.ts`).
import type { Pool } from 'pg';
import type { PbxDriver } from './driver.ts';

export const DIAL_TTL_SECONDS = 30;

interface DialRow {
  id: string;
  connection_id: string;
  extension: string;
  number: string;
  context: string;
}

const EXPIRE = `
  UPDATE call.dial_request SET status = 'expired'
   WHERE status = 'requested'
     AND COALESCE(due_at, requested_at) < now() - make_interval(secs => $1)`;

const CLAIM = `
  UPDATE call.dial_request d SET status = 'dialing'
    FROM call.pbx_connection c
   WHERE c.id = d.connection_id
     AND d.id = (SELECT id FROM call.dial_request
                  WHERE status = 'requested' AND connection_id = ANY($1)
                    AND COALESCE(due_at, requested_at) <= now()
                    AND COALESCE(due_at, requested_at) >= now() - make_interval(secs => $2)
                  ORDER BY COALESCE(due_at, requested_at) LIMIT 1 FOR UPDATE SKIP LOCKED)
  RETURNING d.id, d.connection_id, d.extension, d.number, c.outbound_context AS context`;

async function finish(pool: Pool, id: string, error: unknown) {
  const message = error === undefined ? null : error instanceof Error ? error.message : 'failed';
  await pool.query(
    `UPDATE call.dial_request SET status = $2, error = $3, dialed_at = now() WHERE id = $1`,
    [id, message === null ? 'sent' : 'failed', message?.slice(0, 500) ?? null],
  );
}

/** Dials every pending request of the connections that have a running driver. */
export async function dialPending(pool: Pool, drivers: Map<string, PbxDriver>) {
  await pool.query(EXPIRE, [DIAL_TTL_SECONDS]);
  for (;;) {
    const { rows } = await pool.query<DialRow>(CLAIM, [[...drivers.keys()], DIAL_TTL_SECONDS]);
    const row = rows[0];
    if (!row) return;
    const driver = drivers.get(row.connection_id) as PbxDriver;
    const { extension, number, context } = row;
    const error = await driver.originate({ extension, number, context, id: row.id }).then(
      () => undefined,
      (failure: unknown) => failure ?? new Error('failed'),
    );
    await finish(pool, row.id, error);
  }
}
