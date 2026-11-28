// Outbound email (ADR-005 §Channel 4): only from the outbox event `message.send.requested.v1`.
// The message row + `queued` receipt are committed under (conversation, client_msg_id) before SMTP is
// called, so a duplicate request never mails twice; only a request whose last attempt `failed` is sent
// again (the consumer retries by throwing). Marketing mail needs a granted consent for the address,
// carries a signed unsubscribe link (body + RFC 8058 List-Unsubscribe) and is otherwise `suppressed`.
import type { EventHandler } from '@lavin/events';
import { t } from '@lavin/i18n';
import type { Kek } from '@lavin/settings';
import nodemailer from 'nodemailer';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  EmailAccountError,
  loadEmailAccount,
  normalizeAddress,
  type EmailAccount,
} from './account.ts';
import { marketingAllowed, unsubscribeUrl } from './unsubscribe.ts';

export const SEND_REQUESTED_EVENT = 'message.send.requested.v1';

export const emailSendSchema = z.object({
  channel: z.literal('email'),
  account_id: z.uuid(),
  to: z.email(),
  subject: z.string().min(1).max(998),
  text: z.string().min(1).max(100_000),
  purpose: z.enum(['marketing', 'service']),
  /** Caller-chosen idempotency key. */
  client_msg_id: z.uuid(),
});
export type EmailSend = z.infer<typeof emailSendSchema>;

export interface EmailMail {
  from: string;
  to: string;
  subject: string;
  text: string;
  headers: Record<string, string>;
  /** Only the URL: a comment in List-Unsubscribe trips up some parsers. */
  list?: { unsubscribe: string };
}
/** Sends one mail; returns the provider message id. Replaceable so tests can count SMTP calls. */
export type MailSender = (account: EmailAccount, mail: EmailMail) => Promise<string>;

export const smtpSender: MailSender = async (account, mail) => {
  const { smtp } = account.settings;
  const transport = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    auth: { user: smtp.user, pass: smtp.password },
  });
  try {
    return (await transport.sendMail(mail)).messageId;
  } finally {
    transport.close();
  }
};

export interface EmailSendDeps {
  pool: Pool;
  kek: Kek;
  /** Public base URL of the channel ingress, used in unsubscribe links. */
  publicUrl: string;
  sender?: MailSender;
}

type Claim = { messageId: string; send: boolean };

async function claim(pool: Pool, account: EmailAccount, request: EmailSend): Promise<Claim> {
  const { rows } = await pool.query<{ id: string; created: boolean; last: string | null }>(
    `WITH conversation AS (
       INSERT INTO chnl.conversation (tenant_id, account_id, external_chat_id, last_message_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (tenant_id, account_id, external_chat_id) DO UPDATE SET last_message_at = now()
       RETURNING id),
     created AS (
       INSERT INTO chnl.message (tenant_id, conversation_id, account_id, direction, client_msg_id,
         author_type, subject, body)
       SELECT $1, id, $2, 'out', $4, 'system', $5, $6 FROM conversation
       ON CONFLICT (conversation_id, client_msg_id) WHERE client_msg_id IS NOT NULL DO NOTHING
       RETURNING id)
     SELECT id, true AS created, null AS last FROM created
     UNION ALL
     SELECT m.id, false, (SELECT status FROM chnl.delivery_receipt r WHERE r.message_id = m.id
                           ORDER BY r.at DESC, r.id DESC LIMIT 1)
       FROM chnl.message m, conversation c
      WHERE m.conversation_id = c.id AND m.client_msg_id = $4 AND NOT EXISTS (SELECT 1 FROM created)`,
    [
      account.tenantId,
      account.id,
      normalizeAddress(request.to),
      request.client_msg_id,
      request.subject,
      request.text,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error('email message not claimed');
  if (row.created) await receipt(pool, row.id, { status: 'queued' });
  return { messageId: row.id, send: row.created || row.last === 'failed' };
}

async function receipt(
  pool: Pool,
  messageId: string,
  entry: { status: string; providerRef?: string; error?: string },
) {
  await pool.query(
    'INSERT INTO chnl.delivery_receipt (message_id, status, provider_ref, error) VALUES ($1, $2, $3, $4)',
    [messageId, entry.status, entry.providerRef ?? null, entry.error?.slice(0, 500) ?? null],
  );
}

function compose(account: EmailAccount, request: EmailSend, publicUrl: string): EmailMail {
  const mail = {
    from: account.settings.from,
    to: request.to,
    subject: request.subject,
    text: request.text,
    headers: {},
  };
  if (request.purpose !== 'marketing') return mail;
  const url = unsubscribeUrl(publicUrl, account, request.to);
  return {
    ...mail,
    text: `${request.text}\n\n--\n${t('email.unsubscribe.footer', { url })}`,
    headers: { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    list: { unsubscribe: url },
  };
}

export type EmailSendResult = 'sent' | 'duplicate' | 'suppressed';

export async function sendEmail(deps: EmailSendDeps, request: EmailSend): Promise<EmailSendResult> {
  const account = await loadEmailAccount(deps.pool, deps.kek, { id: request.account_id });
  if (!account) throw new EmailAccountError('email account not found or not active');
  const { messageId, send } = await claim(deps.pool, account, request);
  if (!send) return 'duplicate';
  if (
    request.purpose === 'marketing' &&
    !(await marketingAllowed(deps.pool, account.tenantId, request.to))
  ) {
    await receipt(deps.pool, messageId, { status: 'suppressed', error: 'no marketing consent' });
    return 'suppressed';
  }
  try {
    const providerRef = await (deps.sender ?? smtpSender)(
      account,
      compose(account, request, deps.publicUrl),
    );
    await receipt(deps.pool, messageId, { status: 'sent', providerRef });
    return 'sent';
  } catch (error) {
    // SMTP errors carry the server reply, never our credentials.
    await receipt(deps.pool, messageId, { status: 'failed', error: (error as Error).message });
    throw error;
  }
}

/** Consumer handler; requests for other channels are left to their drivers. */
export function emailSendHandler(deps: EmailSendDeps): EventHandler {
  return async (event) => {
    if ((event.payload as { channel?: unknown }).channel !== 'email') return;
    await sendEmail(deps, emailSendSchema.parse(event.payload));
  };
}
