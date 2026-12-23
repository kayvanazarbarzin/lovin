// Call state in `call.call` / `call.leg`. Every write is a guarded transition (insert-if-absent,
// set-if-null), so a duplicated or replayed AMI event changes nothing and emits nothing; each real
// transition writes one outbox event in the same transaction (AT-05, no duplicates after reconnect).
// A call whose linkedid is a dial request of its connection (Asterisk, T-606) is born pointing at the
// record the request was made from (`related_type/related_id`, set once like the follow-up's link).
import { randomUUID } from 'node:crypto';
import { createEvent, writeOutbox } from '@lavin/events';
import type { Pool, PoolClient } from 'pg';
import type { CallEvent, ChannelSnapshot } from './calls.ts';
import { bridgeLeg, dialLeg, END_DISPOSITION, endDial, type RingingLeg } from './legs.ts';
import { recordSurvey } from './survey.ts';

const UUID_TEXT = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

export interface Connection {
  id: string;
  tenantId: string;
  /** Dialplan contexts that receive calls from outside (trunks). */
  inboundContexts: string[];
}

interface CallRow {
  id: string;
  version: number;
}

export async function transaction<T>(pool: Pool, work: (tx: PoolClient) => Promise<T>): Promise<T> {
  const tx = await pool.connect();
  try {
    await tx.query('BEGIN');
    const result = await work(tx);
    await tx.query('COMMIT');
    return result;
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}

async function emit(
  tx: PoolClient,
  connection: Connection,
  change: {
    type: 'started' | 'answered' | 'ended';
    call: CallRow;
    payload: Record<string, unknown>;
  },
) {
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: connection.tenantId,
      event_type: `call.${change.type}.v1`,
      schema_version: 1,
      aggregate_type: 'call',
      aggregate_id: change.call.id,
      aggregate_version: change.call.version,
      correlation_id: randomUUID(),
      actor: { type: 'service', id: 'cti-gateway' },
      payload: { connection_id: connection.id, ...change.payload },
    }),
  );
}

/** `call.ringing.v1`: an extension starts ringing; its own aggregate (the leg), so call versions stay. */
async function emitRinging(
  tx: PoolClient,
  connection: Connection,
  leg: RingingLeg & { linkedid: string },
) {
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: connection.tenantId,
      event_type: 'call.ringing.v1',
      schema_version: 1,
      aggregate_type: 'call_leg',
      aggregate_id: leg.id,
      aggregate_version: 1,
      correlation_id: randomUUID(),
      actor: { type: 'service', id: 'cti-gateway' },
      payload: {
        connection_id: connection.id,
        call_id: leg.call_id,
        linkedid: leg.linkedid,
        extension: leg.extension,
      },
    }),
  );
}

/** A new call; one born of a dial request takes the request's record (T-606). */
const INSERT_CALL = `INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, caller_number,
     callee_number, started_at, related_type, related_id)
   SELECT $1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::text, $7::timestamptz,
          d.related_type, d.related_id
     FROM (SELECT 1) AS one
     LEFT JOIN call.dial_request d ON d.tenant_id = $1 AND d.connection_id = $2
      AND d.id = (CASE WHEN $3 ~* '${UUID_TEXT}' THEN $3::uuid END)
   ON CONFLICT (connection_id, linkedid) DO NOTHING
   RETURNING id, version::int AS version`;

async function ensureCall(tx: PoolClient, connection: Connection, channel: ChannelSnapshot) {
  const direction = connection.inboundContexts.includes(channel.context ?? '')
    ? 'inbound'
    : 'internal';
  const inserted = await tx.query<CallRow>(INSERT_CALL, [
    connection.tenantId,
    connection.id,
    channel.linkedid,
    direction,
    channel.callerNumber,
    channel.exten,
    channel.at,
  ]);
  const created = inserted.rows[0];
  if (created) {
    const payload = {
      linkedid: channel.linkedid,
      direction,
      caller: channel.callerNumber,
      callee: channel.exten,
    };
    await emit(tx, connection, { type: 'started', call: created, payload });
  }
  const { rows } = await tx.query<{ id: string }>(
    'SELECT id FROM call.call WHERE connection_id = $1 AND linkedid = $2',
    [connection.id, channel.linkedid],
  );
  await tx.query(
    `INSERT INTO call.leg (call_id, uniqueid, channel, extension, started_at)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT (call_id, uniqueid) DO NOTHING`,
    [rows[0]?.id, channel.uniqueid, channel.channel, channel.exten, channel.at],
  );
}

async function answer(tx: PoolClient, connection: Connection, linkedid: string, at: Date) {
  const { rows } = await tx.query<CallRow>(
    `UPDATE call.call SET answered_at = $3, version = version + 1
      WHERE connection_id = $1 AND linkedid = $2 AND answered_at IS NULL AND ended_at IS NULL
      RETURNING id, version::int AS version`,
    [connection.id, linkedid, at],
  );
  if (rows[0])
    await emit(tx, connection, { type: 'answered', call: rows[0], payload: { linkedid } });
}

/**
 * Ends calls of this connection: one `linkedid`, or every open call not in `keep`. `estimated`:
 * `at` is when the gateway noticed (resync after an outage), not the real hangup time.
 */
async function endCalls(
  tx: PoolClient,
  connection: Connection,
  at: Date,
  which: { linkedid?: string; keep?: string[]; estimated?: boolean },
) {
  const { rows } = await tx.query<CallRow & { linkedid: string; disposition: string }>(
    `UPDATE call.call SET ended_at = $2, version = version + 1, end_estimated = $5,
            disposition = ${END_DISPOSITION}
      WHERE connection_id = $1 AND ended_at IS NULL
        AND ($3::text IS NULL OR linkedid = $3) AND ($4::text[] IS NULL OR linkedid <> ALL($4))
      RETURNING id, version::int AS version, linkedid, disposition`,
    [connection.id, at, which.linkedid ?? null, which.keep ?? null, which.estimated ?? false],
  );
  for (const call of rows) {
    await tx.query('UPDATE call.leg SET ended_at = $2 WHERE call_id = $1 AND ended_at IS NULL', [
      call.id,
      at,
    ]);
    const payload = { linkedid: call.linkedid, disposition: call.disposition };
    await emit(tx, connection, { type: 'ended', call, payload });
  }
}

async function hangup(
  tx: PoolClient,
  connection: Connection,
  event: { uniqueid: string; linkedid: string; at: Date },
) {
  await tx.query(
    `UPDATE call.leg SET ended_at = $3 FROM call.call c
      WHERE leg.call_id = c.id AND c.connection_id = $1 AND leg.uniqueid = $2 AND leg.ended_at IS NULL`,
    [connection.id, event.uniqueid, event.at],
  );
  // The originating channel (uniqueid = linkedid) ending ends the call; with CEL on,
  // LINKEDID_END may end it later or earlier — whichever comes first wins, the other is a no-op.
  if (event.uniqueid === event.linkedid)
    await endCalls(tx, connection, event.at, { linkedid: event.linkedid });
}

/** The first queue the call entered; a fact read when it ends, so no event of its own. */
async function firstQueue(
  tx: PoolClient,
  connection: Connection,
  event: { linkedid: string; queue: string },
) {
  await tx.query(
    'UPDATE call.call SET queue = $3 WHERE connection_id = $1 AND linkedid = $2 AND queue IS NULL',
    [connection.id, event.linkedid, event.queue],
  );
}

async function apply(tx: PoolClient, connection: Connection, event: CallEvent) {
  const key = (e: { uniqueid: string; linkedid: string }) => ({
    connectionId: connection.id,
    linkedid: e.linkedid,
    uniqueid: e.uniqueid,
  });
  switch (event.kind) {
    case 'channel':
      await ensureCall(tx, connection, event.channel);
      if (event.channel.up) await answer(tx, connection, event.channel.linkedid, event.channel.at);
      return;
    case 'answered':
      return answer(tx, connection, event.linkedid, event.at);
    case 'hangup':
      return hangup(tx, connection, event);
    case 'dial': {
      const ringing = await dialLeg(tx, key(event), event.extension, event.at);
      if (ringing) await emitRinging(tx, connection, { ...ringing, linkedid: event.linkedid });
      return;
    }
    case 'dialEnd':
      return endDial(tx, key(event), event.disposition, event.at);
    case 'bridged':
      return bridgeLeg(tx, key(event), event.at);
    case 'callEnd':
      return endCalls(tx, connection, event.at, { linkedid: event.linkedid });
    case 'queued':
      return firstQueue(tx, connection, event);
    case 'survey':
      return recordSurvey(tx, connection, event);
  }
}

export function applyCallEvent(
  pool: Pool,
  connection: Connection,
  event: CallEvent,
): Promise<void> {
  return transaction(pool, (tx) => apply(tx, connection, event));
}

/**
 * After a (re)connect: upsert what the PBX reports as live; calls missing from it ended meanwhile,
 * at an unknown time — they end now with `end_estimated` (owner decision, T-214 option b).
 */
export async function reconcile(
  pool: Pool,
  connection: Connection,
  live: ChannelSnapshot[],
  at = new Date(),
) {
  for (const channel of live) await applyCallEvent(pool, connection, { kind: 'channel', channel });
  const keep = [...new Set(live.map((channel) => channel.linkedid))];
  await transaction(pool, (tx) => endCalls(tx, connection, at, { keep, estimated: true }));
}
