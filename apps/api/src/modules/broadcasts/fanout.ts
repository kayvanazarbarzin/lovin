// broadcast.approved.v1 → one chnl.broadcast_recipient per contact (T-211). The whole fan-out runs
// in the consumer's transaction (inbox row, recipient rows and send requests commit together), so a
// worker that dies mid fan-out leaves nothing behind and the redelivery starts over; a recipient row
// that already exists is never requested again. Each request carries client_msg_id = recipient id,
// so the channel gateway sends it at most once. A tenant-wide advisory lock serialises fan-outs, so
// two broadcasts approved together cannot both slip under the frequency cap.
import { createEvent, writeOutbox, type EventEnvelope, type EventHandler } from '@lavin/events';
import { readBroadcastCap, type BroadcastCap } from '@lavin/settings';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { BROADCAST_APPROVED } from './store.ts';

type Reason = 'no_consent' | 'opted_out' | 'no_address' | 'frequency_cap';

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

/** Where to reach the contact on this channel: the address of their newest marketing consent,
 * else a linked channel identity, else (email) the CRM contact's email. */
async function addressOf(context: Context, contactId: string) {
  const { rows } = await context.tx.query<{ address: string | null }>(
    `SELECT coalesce(
       (SELECT address FROM cust.consent
         WHERE tenant_id = $1 AND crm_contact_id = $2 AND purpose = 'marketing' AND channel = $3
           AND address IS NOT NULL ORDER BY recorded_at DESC, id DESC LIMIT 1),
       (SELECT identity_value FROM cust.identity
         WHERE tenant_id = $1 AND crm_contact_id = $2 AND identity_type = $3 AND unlinked_at IS NULL
         ORDER BY created_at DESC LIMIT 1),
       (SELECT lower(trim(fields->>'email')) FROM sale.crm_record
         WHERE tenant_id = $1 AND entity = 'contact' AND record_id = $2 AND $3 = 'email')) AS address`,
    [context.event.tenant_id, contactId, context.broadcast.provider],
  );
  return rows[0]?.address ?? null;
}

/** The newest marketing consent for the contact or the address (an unsubscribe link records the
 * address only) decides; none at all is no opt-in. */
async function consentReason(context: Context, contactId: string, address: string | null) {
  const { rows } = await context.tx.query<{ granted: boolean }>(
    `SELECT granted FROM cust.consent
      WHERE tenant_id = $1 AND purpose = 'marketing' AND channel = $2
        AND (crm_contact_id = $3 OR ($4::text IS NOT NULL AND address = $4))
      ORDER BY recorded_at DESC, id DESC LIMIT 1`,
    [context.event.tenant_id, context.broadcast.provider, contactId, address],
  );
  const consent = rows[0];
  if (!consent) return 'no_consent';
  return consent.granted ? null : 'opted_out';
}

async function overCap(context: Context, contactId: string) {
  const { rows } = await context.tx.query<{ count: string }>(
    `SELECT count(*) FROM chnl.broadcast_recipient
      WHERE tenant_id = $1 AND crm_contact_id = $2 AND status = 'requested'
        AND created_at > now() - make_interval(days => $3)`,
    [context.event.tenant_id, contactId, context.cap.period_days],
  );
  return Number(rows[0]?.count ?? 0) >= context.cap.max_messages;
}

async function reasonFor(context: Context, contactId: string, address: string | null) {
  const refused = await consentReason(context, contactId, address);
  if (refused) return refused;
  if (!address) return 'no_address';
  return (await overCap(context, contactId)) ? 'frequency_cap' : null;
}

async function insertRecipient(
  context: Context,
  input: { contactId: string; address: string | null; reason: Reason | null },
) {
  const { rows } = await context.tx.query<{ id: string }>(
    `INSERT INTO chnl.broadcast_recipient
       (tenant_id, broadcast_id, crm_contact_id, address, status, reason)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (broadcast_id, crm_contact_id) DO NOTHING RETURNING id`,
    [
      context.event.tenant_id,
      context.broadcast.id,
      input.contactId,
      input.address,
      input.reason ? 'suppressed' : 'requested',
      input.reason,
    ],
  );
  return rows[0]?.id ?? null;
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

async function fanOutTo(context: Context, contactId: string) {
  const address = await addressOf(context, contactId);
  const reason = await reasonFor(context, contactId, address);
  const id = await insertRecipient(context, { contactId, address, reason });
  if (id && !reason && address) await requestSend(context, id, address);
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
    for (const contactId of broadcast.contact_ids) await fanOutTo(context, contactId);
  };
}
