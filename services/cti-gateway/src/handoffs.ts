// Voice bot hand-off (T-559, ADR-014 §4): requests recorded by the API are claimed here like monitor
// requests — moved to `starting` under `FOR UPDATE SKIP LOCKED`, so one gateway redirects each call
// at most once — and sent through the driver's `transfer` (AMI Redirect of the caller's channel to
// the tenant's hand-off extension in the connection's outbound context). The bot has no PBX account.
// Only a request younger than HANDOFF_TTL_SECONDS is claimed, older ones expire: TTL plus the AMI
// action's 10 s timeout stays inside the bot's 35 s wait, so no redirect lands after the bot has let
// the call go on in the dialplan.
import type { Pool } from 'pg';
import type { PbxDriver } from './driver.ts';

export const HANDOFF_TTL_SECONDS = 20;

interface HandoffRow {
  id: string;
  connection_id: string;
  channel: string;
  extension: string;
  context: string;
}

const EXPIRE = `
  UPDATE call.handoff_request SET status = 'expired'
   WHERE status = 'requested' AND requested_at < now() - make_interval(secs => $1)`;

const CLAIM = `
  UPDATE call.handoff_request h SET status = 'starting'
    FROM call.pbx_connection c
   WHERE c.id = h.connection_id
     AND h.id = (SELECT id FROM call.handoff_request
                  WHERE status = 'requested' AND connection_id = ANY($1)
                    AND requested_at >= now() - make_interval(secs => $2)
                  ORDER BY requested_at LIMIT 1 FOR UPDATE SKIP LOCKED)
  RETURNING h.id, h.connection_id, h.channel, h.extension, c.outbound_context AS context`;

const errorCode = (failure: unknown) =>
  `PBX_ERROR: ${failure instanceof Error ? failure.message : 'failed'}`.slice(0, 500);

async function transfer(driver: PbxDriver | undefined, row: HandoffRow) {
  if (!driver) throw new Error('no running driver');
  await driver.transfer({ channel: row.channel, extension: row.extension, context: row.context });
}

/** Redirects every pending hand-off of the connections that have a running driver. */
export async function handoffPending(pool: Pool, drivers: Map<string, PbxDriver>) {
  await pool.query(EXPIRE, [HANDOFF_TTL_SECONDS]);
  for (;;) {
    const { rows } = await pool.query<HandoffRow>(CLAIM, [[...drivers.keys()], HANDOFF_TTL_SECONDS]);
    const row = rows[0];
    if (!row) return;
    const error = await transfer(drivers.get(row.connection_id), row).then(() => null, errorCode);
    await pool.query(
      `UPDATE call.handoff_request SET status = $2, error = $3,
         sent_at = CASE WHEN $2 = 'sent' THEN now() END WHERE id = $1`,
      [row.id, error === null ? 'sent' : 'failed', error],
    );
  }
}
