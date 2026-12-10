// KPI-09 chaos run (T-418): what the driver writes and reads to judge an outage, from inside the
// project's networks — send requests (as the platform makes them) and their receipts, account
// health and PBX status, calls and their events, the alert in Alertmanager and its mail in
// GreenMail, and the Bot API stand-in's record of what it accepted.
import { randomUUID } from 'node:crypto';
import { createEvent, writeOutbox } from '@lavin/events';
import type pg from 'pg';
import { MAIL, type ChaosIds } from './chaos-seed.ts';

const ALERTMANAGER = 'http://alertmanager:9093';
export const GREENMAIL = 'http://greenmail:8080';
export const BOT_API = 'http://bot-api:8081';

export interface Probe {
  pool: pg.Pool;
  tenant: string;
  ids: ChaosIds;
}

export type Channel = 'bale' | 'email';

function payloadOf(ids: ChaosIds, channel: Channel, text: string) {
  const client_msg_id = randomUUID();
  if (channel === 'bale')
    return { channel, account_id: ids.baleAccount, chat_id: '7000', text, client_msg_id };
  const to = MAIL.customer;
  const email = { to, subject: text, text: 'KPI-09', purpose: 'service' };
  return { channel, account_id: ids.emailAccount, ...email, client_msg_id };
}

/** `message.send.requested.v1` per text, written to the outbox; returns the client_msg_ids. */
export async function requestSends(probe: Probe, channel: Channel, texts: string[]) {
  const client = await probe.pool.connect();
  const ids: string[] = [];
  try {
    for (const text of texts) {
      const payload = payloadOf(probe.ids, channel, text);
      const event = createEvent({
        tenant_id: probe.tenant,
        event_type: 'message.send.requested.v1',
        schema_version: 1,
        aggregate_type: 'message',
        aggregate_id: payload.client_msg_id,
        aggregate_version: 1,
        correlation_id: randomUUID(),
        actor: { type: 'system', id: 'kpi-09-chaos' },
        payload,
      });
      await writeOutbox(client, event);
      ids.push(payload.client_msg_id);
    }
  } finally {
    client.release();
  }
  return ids;
}

/** Per message of these ids: its `sent` receipts (one each when every send went out once). */
export async function sentReceipts(pool: pg.Pool, clientMsgIds: string[]) {
  const { rows } = await pool.query<{ sent: number }>(
    `SELECT (SELECT count(*)::int FROM chnl.delivery_receipt r
              WHERE r.message_id = m.id AND r.status = 'sent') AS sent
       FROM chnl.message m WHERE m.client_msg_id = ANY($1::uuid[])`,
    [clientMsgIds],
  );
  return rows.map((row) => row.sent);
}

export const allSent = async (pool: pg.Pool, clientMsgIds: string[]) => {
  const sent = await sentReceipts(pool, clientMsgIds);
  return sent.length === clientMsgIds.length && sent.every((count) => count >= 1);
};

export async function accountHealth(pool: pg.Pool, accountId: string) {
  const { rows } = await pool.query<{ health: string }>(
    'SELECT health FROM chnl.account WHERE id = $1',
    [accountId],
  );
  return rows[0]?.health ?? 'missing';
}

export async function pbxStatus(probe: Probe) {
  const { rows } = await probe.pool.query<{ status: string }>(
    'SELECT status FROM call.pbx_connection WHERE id = $1',
    [probe.ids.pbx],
  );
  return rows[0]?.status ?? 'missing';
}

export interface CallRow {
  id: string;
  ended: boolean;
  estimated: boolean;
}

export async function calls(probe: Probe): Promise<CallRow[]> {
  const { rows } = await probe.pool.query<CallRow>(
    `SELECT id, ended_at IS NOT NULL AS ended, end_estimated AS estimated FROM call.call
      WHERE connection_id = $1 ORDER BY started_at`,
    [probe.ids.pbx],
  );
  return rows;
}

/** Call events written more than once for the same call and type (the CTI test's measure). */
export async function duplicateCallEvents(pool: pg.Pool) {
  const { rows } = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM (SELECT 1 FROM evnt.outbox WHERE aggregate_type = 'call'
       GROUP BY aggregate_id, event_type HAVING count(*) > 1) d`,
  );
  return rows[0]?.n ?? -1;
}

export async function reachable(url: string) {
  return fetch(url, { signal: AbortSignal.timeout(3_000) }).then(
    (response) => response.ok,
    () => false,
  );
}

/** LavinProviderDown for this provider label is active in Alertmanager. */
export async function alertActive(provider: string) {
  const filters = ['alertname="LavinProviderDown"', `provider="${provider}"`]
    .map((filter) => `filter=${encodeURIComponent(filter)}`)
    .join('&');
  const answer = await fetch(`${ALERTMANAGER}/api/v2/alerts?active=true&${filters}`, {
    signal: AbortSignal.timeout(5_000),
  });
  const alerts = (await answer.json()) as { status: { state: string } }[];
  return alerts.some((alert) => alert.status.state === 'active');
}

/** Mails in a GreenMail mailbox (its REST API), body decoded. */
export async function inbox(address: string) {
  const answer = await fetch(`${GREENMAIL}/api/user/${encodeURIComponent(address)}/messages/`, {
    signal: AbortSignal.timeout(5_000),
  });
  if (!answer.ok) throw new Error(`GreenMail API: HTTP ${answer.status}`);
  const mails = (await answer.json()) as { subject: string; mimeMessage: string }[];
  return mails.map((mail) => ({ subject: mail.subject, body: bodyText(mail.mimeMessage) }));
}

/** The text of a single-part mail: base64 or quoted-printable (nodemailer's choices) or plain. */
function bodyText(mime: string) {
  const split = mime.search(/\r?\n\r?\n/);
  const head = mime.slice(0, Math.max(split, 0));
  const body = mime.slice(Math.max(split, 0)).trim();
  if (/content-transfer-encoding:\s*base64/i.test(head))
    return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
  if (!/content-transfer-encoding:\s*quoted-printable/i.test(head)) return body;
  const bytes = body
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-F]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
  return Buffer.from(bytes, 'latin1').toString('utf8');
}

/** The operations contact got the alert mail naming this provider. */
export async function alertMailed(provider: string) {
  const mails = await inbox(MAIL.ops);
  return mails.some((mail) => mail.body.includes(`provider=${provider}`));
}

export async function botSent() {
  // the Bot API stand-in inside the chaos project's own network (plain HTTP by design)
  // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request
  const answer = await fetch(`${BOT_API}/sent`, { signal: AbortSignal.timeout(5_000) });
  return (await answer.json()) as { text: string; chat_id: string }[];
}
