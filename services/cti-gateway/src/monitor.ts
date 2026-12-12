// Supervisor monitor (T-521, PRD CTI-007): requests recorded by the API are claimed here like
// click-to-call requests — moved to `starting` under `FOR UPDATE SKIP LOCKED`, so one gateway
// starts each at most once — and started through the driver's monitor capability (ChanSpy on
// Asterisk). A driver without it answers PBX_CAPABILITY_MISSING; a request nobody picked up within
// MONITOR_TTL_SECONDS expires rather than joining a call much later.
import type { Pool } from 'pg';
import { PbxCapabilityMissingError, type MonitorMode, type PbxDriver } from './driver.ts';

export const MONITOR_TTL_SECONDS = 30;

interface MonitorRow {
  id: string;
  connection_id: string;
  supervisor_extension: string;
  agent_extension: string;
  mode: MonitorMode;
  context: string;
}

const EXPIRE = `
  UPDATE call.monitor_request SET status = 'expired'
   WHERE status = 'requested' AND requested_at < now() - make_interval(secs => $1)`;

const CLAIM = `
  UPDATE call.monitor_request m SET status = 'starting'
    FROM call.pbx_connection c
   WHERE c.id = m.connection_id
     AND m.id = (SELECT id FROM call.monitor_request
                  WHERE status = 'requested' AND connection_id = ANY($1)
                  ORDER BY requested_at LIMIT 1 FOR UPDATE SKIP LOCKED)
  RETURNING m.id, m.connection_id, m.supervisor_extension, m.agent_extension, m.mode,
            c.outbound_context AS context`;

async function start(driver: PbxDriver | undefined, row: MonitorRow) {
  if (!driver?.monitor) throw new PbxCapabilityMissingError('call monitor');
  await driver.monitor({
    extension: row.supervisor_extension,
    agentExtension: row.agent_extension,
    mode: row.mode,
    context: row.context,
  });
}

const errorCode = (failure: unknown) =>
  failure instanceof PbxCapabilityMissingError
    ? failure.code
    : `PBX_ERROR: ${failure instanceof Error ? failure.message : 'failed'}`.slice(0, 500);

/** Starts every pending monitor request of the connections that have a running driver. */
export async function monitorPending(pool: Pool, drivers: Map<string, PbxDriver>) {
  await pool.query(EXPIRE, [MONITOR_TTL_SECONDS]);
  for (;;) {
    const { rows } = await pool.query<MonitorRow>(CLAIM, [[...drivers.keys()]]);
    const row = rows[0];
    if (!row) return;
    const error = await start(drivers.get(row.connection_id), row).then(() => null, errorCode);
    await pool.query(
      `UPDATE call.monitor_request SET status = $2, error = $3, sent_at = now() WHERE id = $1`,
      [row.id, error === null ? 'sent' : 'failed', error],
    );
  }
}
