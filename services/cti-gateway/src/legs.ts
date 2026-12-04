// Leg facts (T-214): which extension a leg dialed, how its dial ended, when it started talking.
// Guarded like the call rows (set-if-null), so replays change nothing. The only leg event is
// `call.ringing.v1` (screen pop, T-215); the call's own transitions stay started/answered/ended.
import type { PoolClient } from 'pg';
import type { LegDisposition } from './calls.ts';

interface LegKey {
  connectionId: string;
  linkedid: string;
  uniqueid: string;
}

const CALL = 'SELECT id, started_at FROM call.call WHERE connection_id = $1 AND linkedid = $2';

export interface RingingLeg {
  id: string;
  call_id: string;
  extension: string;
}

/** Records a dialed leg; returns it the first time its extension starts ringing (T-215). */
export async function dialLeg(tx: PoolClient, key: LegKey, extension: string | null, at: Date) {
  await tx.query(
    `INSERT INTO call.leg (call_id, uniqueid, extension, started_at)
     SELECT id, $3, $4, $5 FROM (${CALL}) c
     ON CONFLICT (call_id, uniqueid) DO UPDATE SET extension = COALESCE(leg.extension, excluded.extension)`,
    [key.connectionId, key.linkedid, key.uniqueid, extension, at],
  );
  if (!extension) return null;
  // The dial string names the ringing extension, whatever the channel itself reported.
  const { rows } = await tx.query<RingingLeg>(
    `UPDATE call.leg SET ringing_at = $4 FROM (${CALL}) c
      WHERE leg.call_id = c.id AND leg.uniqueid = $3 AND leg.ringing_at IS NULL
      RETURNING leg.id, leg.call_id, $5::text AS extension`,
    [key.connectionId, key.linkedid, key.uniqueid, at, extension],
  );
  return rows[0] ?? null;
}

/** Closes a dialed leg; an answered one makes its extension (and that extension's agent) the call's. */
export async function endDial(tx: PoolClient, key: LegKey, disposition: LegDisposition, at: Date) {
  const { rows } = await tx.query<{ call_id: string; extension: string | null }>(
    `UPDATE call.leg SET disposition = $4,
            answered_at = CASE WHEN $4 = 'answered' THEN COALESCE(answered_at, $5) ELSE answered_at END
       FROM (${CALL}) c
      WHERE leg.call_id = c.id AND leg.uniqueid = $3 AND leg.disposition IS NULL
      RETURNING leg.call_id, leg.extension`,
    [key.connectionId, key.linkedid, key.uniqueid, disposition, at],
  );
  const leg = rows[0];
  if (leg && disposition === 'answered' && leg.extension) {
    await tx.query(
      `UPDATE call.call c SET extension = $2,
              agent_user_id = (SELECT a.user_id FROM call.agent_extension a
                                WHERE a.connection_id = c.connection_id AND a.extension = $2)
        WHERE c.id = $1`,
      [leg.call_id, leg.extension],
    );
  }
}

export async function bridgeLeg(tx: PoolClient, key: LegKey, at: Date) {
  await tx.query(
    `UPDATE call.leg SET answered_at = $4 FROM (${CALL}) c
      WHERE leg.call_id = c.id AND leg.uniqueid = $3 AND leg.answered_at IS NULL`,
    [key.connectionId, key.linkedid, key.uniqueid, at],
  );
}

/** Disposition of a call when it ends: answered, else busy/failed from its dialed legs, else missed. */
export const END_DISPOSITION = `CASE
  WHEN answered_at IS NOT NULL THEN 'answered'
  WHEN EXISTS (SELECT 1 FROM call.leg l WHERE l.call_id = call.id AND l.disposition = 'busy') THEN 'busy'
  WHEN EXISTS (SELECT 1 FROM call.leg l WHERE l.call_id = call.id AND l.disposition = 'failed')
   AND NOT EXISTS (SELECT 1 FROM call.leg l WHERE l.call_id = call.id AND l.disposition = 'missed')
  THEN 'failed'
  ELSE 'missed' END`;
