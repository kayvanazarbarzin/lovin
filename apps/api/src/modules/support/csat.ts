// CSAT after a case closes (E09.F4, E2E-02 step 6, T-123).
// - case.closed.v1 → one care.csat_request per case. Sent only through a channel the customer gave
//   a granted `service` consent for (the case's own consent or the contact's newest one): a case
//   that came in by email/Bale is asked on that channel only; a phone/manual/API case on email or
//   Bale, whichever is consented. No such consent or no sending account → row `skipped`, nothing sent.
// - message.received.v1 → a reply that is just a digit 1–5 from the asked address answers the
//   newest open survey within REPLY_WINDOW; the score lands on care.ticket.csat.
import { createEvent, writeOutbox, type EventEnvelope, type EventHandler } from '@lavin/events';
import { normalizePersian, t } from '@lavin/i18n';
import { activeValues, NOTIFY_BALE_ACCOUNT, NOTIFY_EMAIL_ACCOUNT } from '@lavin/settings';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { writeAudit } from '../audit/index.ts';

type CsatChannel = 'email' | 'bale';
const SENDABLE: readonly CsatChannel[] = ['email', 'bale'];
/** A digit sent weeks later is more likely an answer to something else than to the survey. */
const REPLY_WINDOW = '7 days';

interface ClosedCase {
  id: string;
  number: string;
  source: string;
  consent_id: string | null;
  crm_contact_id: string | null;
}

interface Consent {
  id: string;
  channel: CsatChannel;
  address: string | null;
  granted: boolean;
}

/** Channels a survey may use: the case's own messaging channel, or any for voice/manual cases. */
function allowedChannels(source: string): readonly CsatChannel[] {
  if (source === 'email' || source === 'bale') return [source];
  if (source === 'phone' || source === 'manual' || source === 'api') return SENDABLE;
  return [];
}

async function closedCase(tx: ClientBase, event: EventEnvelope) {
  const { rows } = await tx.query<ClosedCase>(
    `SELECT id, number, source, consent_id, crm_contact_id FROM care.ticket
      WHERE id = $1 AND tenant_id = $2 AND status = 'closed'`,
    [String(event.payload['case_id']), event.tenant_id],
  );
  return rows[0];
}

/** Newest service consent per allowed channel; the first granted one with an address wins. */
async function consentedChannel(tx: ClientBase, tenantId: string, ticket: ClosedCase) {
  const channels = allowedChannels(ticket.source);
  const { rows } = await tx.query<Consent>(
    `SELECT DISTINCT ON (channel) id, channel, address, granted FROM cust.consent
      WHERE tenant_id = $1 AND purpose = 'service' AND channel = ANY($2)
        AND (id = $3 OR (crm_contact_id IS NOT NULL AND crm_contact_id = $4))
      ORDER BY channel, recorded_at DESC`,
    [tenantId, channels, ticket.consent_id, ticket.crm_contact_id],
  );
  const usable = (channel: CsatChannel) =>
    rows.find((row) => row.channel === channel && row.granted && row.address);
  return channels.map(usable).find(Boolean);
}

async function sendingAccount(tx: ClientBase, tenantId: string, channel: CsatChannel) {
  const key = channel === 'email' ? NOTIFY_EMAIL_ACCOUNT : NOTIFY_BALE_ACCOUNT;
  const values = await activeValues(tx, tenantId, 'prod', [key]);
  const parsed = z.uuid().safeParse(values.get(key)?.value);
  return parsed.success ? parsed.data : null;
}

async function insertRequest(
  tx: ClientBase,
  event: EventEnvelope,
  row: { ticketId: string; status: string; consent?: Consent; skipReason?: string },
) {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO care.csat_request (tenant_id, ticket_id, channel, address, consent_id, status, skip_reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (ticket_id) DO NOTHING RETURNING id`,
    [
      event.tenant_id,
      row.ticketId,
      row.consent?.channel ?? null,
      row.consent?.address ?? null,
      row.consent?.id ?? null,
      row.status,
      row.skipReason ?? null,
    ],
  );
  return rows[0]?.id ?? null;
}

function sendPayload(channel: CsatChannel, input: { account: string; to: string; number: string }) {
  const params = { number: input.number };
  const text = t('csat.request.text', params);
  if (channel === 'bale') return { channel, account_id: input.account, chat_id: input.to, text };
  const subject = t('csat.request.subject', params);
  return { channel, account_id: input.account, to: input.to, subject, text, purpose: 'service' };
}

async function requestSend(tx: ClientBase, event: EventEnvelope, id: string, payload: object) {
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: event.tenant_id,
      event_type: 'message.send.requested.v1',
      schema_version: 1,
      aggregate_type: 'csat_request',
      aggregate_id: id,
      aggregate_version: 1,
      correlation_id: event.correlation_id,
      causation_id: event.event_id,
      actor: { type: 'system', id: 'support-csat' },
      payload: { ...payload, client_msg_id: id },
    }),
  );
}

export function requestCsat(): EventHandler {
  return async (event, tx) => {
    if (event.event_type !== 'case.closed.v1') return;
    const ticket = await closedCase(tx, event);
    if (!ticket) return;
    const ticketId = ticket.id;
    const consent = await consentedChannel(tx, event.tenant_id, ticket);
    if (!consent?.address) {
      await insertRequest(tx, event, { ticketId, status: 'skipped', skipReason: 'no_consent' });
      return;
    }
    const account = await sendingAccount(tx, event.tenant_id, consent.channel);
    if (!account) {
      await insertRequest(tx, event, { ticketId, status: 'skipped', skipReason: 'no_account' });
      return;
    }
    const id = await insertRequest(tx, event, { ticketId, status: 'requested', consent });
    if (!id) return;
    const to = consent.address;
    await requestSend(
      tx,
      event,
      id,
      sendPayload(consent.channel, { account, to, number: ticket.number }),
    );
  };
}

interface Reply {
  provider: string;
  author_id: string | null;
  external_chat_id: string;
  body: string | null;
}

async function inboundReply(tx: ClientBase, event: EventEnvelope) {
  const { rows } = await tx.query<Reply>(
    `SELECT a.provider, m.author_id, c.external_chat_id, m.body
       FROM chnl.message m JOIN chnl.conversation c ON c.id = m.conversation_id
       JOIN chnl.account a ON a.id = m.account_id
      WHERE m.id = $1 AND m.tenant_id = $2 AND m.direction = 'in'`,
    [event.aggregate_id, event.tenant_id],
  );
  return rows[0];
}

/** The score when the reply's first line is a single digit 1–5 (Persian or Latin), else null. */
export function parseScore(body: string | null): number | null {
  const firstLine =
    normalizePersian(body ?? '')
      .split(/\r?\n/u)[0]
      ?.trim() ?? '';
  return /^[1-5]$/u.test(firstLine) ? Number(firstLine) : null;
}

async function answerOpenRequest(
  tx: ClientBase,
  event: EventEnvelope,
  input: { channel: string; address: string; score: number },
) {
  const { rows } = await tx.query<{ id: string; ticket_id: string }>(
    `UPDATE care.csat_request SET status = 'answered', score = $4, answered_at = now()
      WHERE id = (SELECT id FROM care.csat_request
                   WHERE tenant_id = $1 AND channel = $2 AND address = $3 AND status = 'requested'
                     AND requested_at > now() - $5::interval
                   ORDER BY requested_at DESC LIMIT 1 FOR UPDATE)
      RETURNING id, ticket_id`,
    [event.tenant_id, input.channel, input.address, input.score, REPLY_WINDOW],
  );
  return rows[0];
}

export function recordCsatReply(): EventHandler {
  return async (event, tx) => {
    if (event.event_type !== 'message.received.v1') return;
    const reply = await inboundReply(tx, event);
    const score = parseScore(reply?.body ?? null);
    if (!reply || score === null || !SENDABLE.includes(reply.provider as CsatChannel)) return;
    const address = reply.provider === 'email' ? reply.author_id : reply.external_chat_id;
    if (!address) return;
    const answered = await answerOpenRequest(tx, event, {
      channel: reply.provider,
      address,
      score,
    });
    if (!answered) return;
    await tx.query('UPDATE care.ticket SET csat = $2, version = version + 1 WHERE id = $1', [
      answered.ticket_id,
      score,
    ]);
    await writeAudit(tx, {
      tenant_id: event.tenant_id,
      actor_type: 'system',
      actor_id: 'support-csat',
      action: 'support.case.csat',
      entity_type: 'case',
      entity_id: answered.ticket_id,
      changes: { csat: score, csat_request_id: answered.id },
      outcome: 'success',
      correlation_id: event.correlation_id,
    });
  };
}
