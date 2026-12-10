// Alertmanager's webhook (T-412): `POST /alerts` on the worker's health port, with the bearer token
// ALERT_WEBHOOK_TOKEN checked before the body is read. Each notification is mailed in Persian to
// every `ops.alert_contact` address through the `notify.email_account` account, straight over SMTP
// and not through the outbox: an alert must go out even when event delivery is what broke. A failed
// send answers 502 and a missing account 503, so Alertmanager retries; no contact answers 200.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadEmailAccount, smtpSender, type MailSender } from '@lavin/channel-gateway';
import { formatDate, isMessageKey, t } from '@lavin/i18n';
import { activeValues, NOTIFY_EMAIL_ACCOUNT, readAlertContacts, type Kek } from '@lavin/settings';
import type pg from 'pg';
import { z } from 'zod';

const MAX_BODY_BYTES = 1024 * 1024;
const status = z.enum(['firing', 'resolved']);
const alertSchema = z.object({
  status,
  labels: z.record(z.string(), z.string().max(500)),
  annotations: z.record(z.string(), z.string().max(2000)).default({}),
  startsAt: z.string().max(64),
});
const payloadSchema = z.object({
  version: z.literal('4'),
  status,
  alerts: z.array(alertSchema).min(1).max(200),
});
export type AlertPayload = z.infer<typeof payloadSchema>;
type Alert = AlertPayload['alerts'][number];

/** The Persian name of a rule, else the rule's own name. */
function title(name: string) {
  const key = `ops.alert.rule.${name}`;
  return isMessageKey(key) ? t(key) : name;
}

/** Alertmanager sends nanoseconds; Date reads milliseconds. */
const startedAt = (value: string) => new Date(value.replace(/(\.\d{3})\d+/, '$1'));

function alertText(alert: Alert) {
  const { alertname = '-', severity = '-', ...rest } = alert.labels;
  const labels = Object.entries(rest)
    .map(([name, value]) => `${name}=${value}`)
    .join('، ');
  const summary = alert.annotations['summary'];
  return [
    t('ops.alert.line.title', { title: title(alertname), name: alertname }),
    t('ops.alert.line.status', { status: t(`ops.alert.status.${alert.status}`), severity }),
    t('ops.alert.line.started', {
      at: formatDate(startedAt(alert.startsAt), { withTime: true }),
    }),
    ...(summary ? [t('ops.alert.line.summary', { summary })] : []),
    ...(labels ? [t('ops.alert.line.labels', { labels })] : []),
  ].join('\n');
}

export function renderAlertMail(payload: AlertPayload) {
  const names = [...new Set(payload.alerts.map((alert) => alert.labels['alertname'] ?? '-'))];
  const subject = t('ops.alert.subject', {
    status: t(`ops.alert.status.${payload.status}`),
    names: names.map(title).join('، '),
    count: payload.alerts.length,
  });
  return { subject, text: payload.alerts.map(alertText).join('\n\n') };
}

export interface AlertMailDeps {
  pool: pg.Pool;
  kek: Kek;
  /** The installation's tenant: its notification account sends the mail. */
  tenantId: string;
  token: string;
  log: (job: string, error: unknown) => void;
  /** Replaceable so unit tests need no SMTP server. */
  send?: MailSender;
}

async function notifyAccount(deps: AlertMailDeps) {
  const values = await activeValues(deps.pool, deps.tenantId, 'prod', [NOTIFY_EMAIL_ACCOUNT]);
  const id = z.guid().safeParse(values.get(NOTIFY_EMAIL_ACCOUNT)?.value);
  if (!id.success) return null;
  const account = await loadEmailAccount(deps.pool, deps.kek, { id: id.data });
  return account?.tenantId === deps.tenantId ? account : null;
}

export async function deliverAlerts(deps: AlertMailDeps, payload: AlertPayload) {
  const contacts = await readAlertContacts(deps.pool);
  if (contacts.length === 0) return { status: 200, sent: 0 };
  const account = await notifyAccount(deps);
  if (!account) return { status: 503, sent: 0 };
  const mail = renderAlertMail(payload);
  const send = deps.send ?? smtpSender;
  for (const to of contacts)
    await send(account, { from: account.settings.from, to, ...mail, headers: {} });
  return { status: 200, sent: contacts.length };
}

const digest = (value: string) => createHash('sha256').update(value).digest();
function authorized(header: string | undefined, token: string) {
  const given = /^Bearer (.+)$/.exec(header ?? '')?.[1] ?? '';
  return timingSafeEqual(digest(given), digest(token));
}

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function alertsHandler(deps: AlertMailDeps) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    const reply = (code: number, body: object) =>
      response.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (!authorized(request.headers.authorization, deps.token))
      return reply(401, { code: 'UNAUTHORIZED' });
    const text = await readBody(request);
    if (text === null) return reply(413, { code: 'TOO_LARGE' });
    const parsed = payloadSchema.safeParse(parseJson(text));
    if (!parsed.success) return reply(400, { code: 'INVALID_ALERT' });
    try {
      const result = await deliverAlerts(deps, parsed.data);
      return reply(result.status, { sent: result.sent });
    } catch (error) {
      deps.log('alert-mail', error);
      return reply(502, { code: 'ALERT_MAIL_FAILED' });
    }
  };
}
