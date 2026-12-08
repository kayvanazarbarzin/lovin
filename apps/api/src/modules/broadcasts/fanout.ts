// broadcast.approved.v1 → one chnl.broadcast_recipient per contact (T-211). The whole fan-out runs
// in the consumer's transaction (inbox row, recipient rows and send requests commit together), so a
// worker that dies mid fan-out leaves nothing behind and the redelivery starts over; a recipient row
// that already exists is never requested again. Who is suppressed, and why, comes from the shared
// audience statement (audience.ts) that the segment preview runs too. Each request carries
// client_msg_id = recipient id, so the channel gateway sends it at most once. A tenant-wide
// advisory lock serialises fan-outs, so two broadcasts approved together cannot both slip under
// the frequency cap.
import { createEvent, writeOutbox, type EventEnvelope, type EventHandler } from '@lavin/events';
import { readBroadcastCap, type BroadcastCap } from '@lavin/settings';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { audienceQuery } from './audience.ts';
import { BROADCAST_APPROVED } from './store.ts';

interface Broadcast {
  id: string;
  account_id: string;
  provider: string;
  subject: string | null;
  body: string;
  contact_ids: string[];
}

interface Context {
  tx: ClientBase;
  event: EventEnvelope;
  broadcast: Broadcast;
  cap: BroadcastCap;
}

async function approvedBroadcast(tx: ClientBase, event: EventEnvelope) {
  const id = z.uuid().parse(event.payload['broadcast_id']);
  const { rows } = await tx.query<Broadcast>(
    `SELECT b.id, b.account_id, a.provider, b.subject, b.body, b.contact_ids
       FROM chnl.broadcast b JOIN chnl.account a ON a.id = b.account_id
      WHERE b.id = $1 AND b.tenant_id = $2 AND b.status = 'approved'`,
    [id, event.tenant_id],
  );
  return rows[0];
}

/** One recipient row per contact (nothing for a row that already exists), judged by the shared
 * audience statement; returns the new rows. */
async function insertRecipients(context: Context) {
  const { tx, event, broadcast, cap } = context;
  const audience = audienceQuery({
    tenantId: event.tenant_id,
    channel: broadcast.provider,
    cap,
    candidates: (first) => ({
      text: `SELECT unnest($${first}::text[]) AS contact_id`,
      values: [broadcast.contact_ids],
    }),
  });
  const { rows } = await tx.query<{ id: string; address: string | null; status: string }>(
    `INSERT INTO chnl.broadcast_recipient
       (tenant_id, broadcast_id, crm_contact_id, address, status, reason)
     SELECT $1, $${audience.values.length + 1}, a.contact_id, a.address,
            CASE WHEN a.reason IS NULL THEN 'requested' ELSE 'suppressed' END, a.reason
       FROM (${audience.text}) a
     ON CONFLICT (broadcast_id, crm_contact_id) DO NOTHING RETURNING id, address, status`,
    [...audience.values, broadcast.id],
  );
  return rows;
}

function sendPayload(broadcast: Broadcast, address: string) {
  const common = { account_id: broadcast.account_id, text: broadcast.body };
  if (broadcast.provider === 'email')
    return {
      ...common,
      channel: 'email',
      to: address,
      subject: broadcast.subject,
      purpose: 'marketing',
    };
  return { ...common, channel: broadcast.provider, chat_id: address };
}

async function requestSend(context: Context, recipientId: string, address: string) {
  const { event, broadcast } = context;
  await writeOutbox(
    context.tx,
    createEvent({
      tenant_id: event.tenant_id,
      event_type: 'message.send.requested.v1',
      schema_version: 1,
      aggregate_type: 'broadcast_recipient',
      aggregate_id: recipientId,
      aggregate_version: 1,
      correlation_id: event.correlation_id,
      causation_id: event.event_id,
      actor: { type: 'system', id: 'broadcast' },
      payload: { ...sendPayload(broadcast, address), client_msg_id: recipientId },
    }),
  );
}

export function broadcastFanout(): EventHandler {
  return async (event, tx) => {
    if (event.event_type !== BROADCAST_APPROVED) return;
    const broadcast = await approvedBroadcast(tx, event);
    if (!broadcast) return;
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `chnl.broadcast:${event.tenant_id}`,
    ]);
    const cap = await readBroadcastCap(tx, event.tenant_id);
    const context = { tx, event, broadcast, cap };
    for (const recipient of await insertRecipients(context))
      if (recipient.status === 'requested' && recipient.address)
        await requestSend(context, recipient.id, recipient.address);
  };
}
