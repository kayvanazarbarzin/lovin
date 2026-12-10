// Storing one inbound mail (ADR-005 §Channel 3), shared by IMAP and POP3: one transaction upserts the
// sender's conversation, inserts the message under the unique (tenant, account, external id) index
// (external id = Message-ID, else a protocol id) and writes `message.received.v1` only when the insert
// happened. A POP3 mail also records its UIDL in the same transaction (T-354), so it is read once.
import { randomUUID } from 'node:crypto';
import { createEvent, writeOutbox } from '@lavin/events';
import type { ParsedMail } from 'mailparser';
import type { Pool, PoolClient } from 'pg';
import { normalizeAddress, type EmailAccount } from './account.ts';

/** One poll's counts: new mails, mails already stored, mails without a sender. */
export interface PollResult {
  stored: number;
  duplicates: number;
  skipped: number;
}

/** Larger mails are stored from the envelope only (bounded memory per poll). */
export const MAX_MAIL_BYTES = 25 * 1024 * 1024;
const MAX_BODY_CHARS = 100_000;

export interface InboundMail {
  externalId: string;
  from: string;
  subject: string | null;
  text: string | null;
  attachments: { filename: string | null; content_type: string; size: number }[];
  date: Date;
}

export function toInbound(parsed: ParsedMail, fallbackId: string): InboundMail | null {
  const from = parsed.from?.value[0]?.address;
  if (!from) return null;
  return {
    externalId: parsed.messageId ?? fallbackId,
    from: normalizeAddress(from),
    subject: parsed.subject ?? null,
    text: parsed.text?.slice(0, MAX_BODY_CHARS) ?? null,
    attachments: parsed.attachments.map((file) => ({
      filename: file.filename ?? null,
      content_type: file.contentType,
      size: file.size,
    })),
    date: parsed.date ?? new Date(),
  };
}

const INSERT_MESSAGE = `WITH conversation AS (
     INSERT INTO chnl.conversation (tenant_id, account_id, external_chat_id, last_message_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, account_id, external_chat_id) DO UPDATE SET last_message_at =
       greatest(chnl.conversation.last_message_at, excluded.last_message_at)
     RETURNING id)
   INSERT INTO chnl.message (tenant_id, conversation_id, account_id, direction, external_message_id,
     author_type, author_id, subject, body, attachments, created_at)
   SELECT $1, id, $2, 'in', $5, 'contact', $3, $6, $7, $8, $4 FROM conversation
   ON CONFLICT (tenant_id, account_id, external_message_id) WHERE direction = 'in' DO NOTHING
   RETURNING id, conversation_id`;

/** Stores one mail; true when it was new. `uidl` (POP3) is recorded either way. */
export async function store(
  pool: Pool,
  account: EmailAccount,
  mail: InboundMail,
  uidl?: string,
): Promise<boolean> {
  const tx = await pool.connect();
  try {
    await tx.query('BEGIN');
    const { rows } = await tx.query<{ id: string; conversation_id: string }>(INSERT_MESSAGE, [
      account.tenantId,
      account.id,
      mail.from,
      mail.date,
      mail.externalId,
      mail.subject,
      mail.text,
      JSON.stringify(mail.attachments),
    ]);
    const row = rows[0];
    if (row) await writeOutbox(tx, received(account, row.id, row.conversation_id));
    if (uidl) await rememberUidl(tx, account, uidl);
    await tx.query('COMMIT');
    return Boolean(row);
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}

function received(account: EmailAccount, messageId: string, conversationId: string) {
  return createEvent({
    tenant_id: account.tenantId,
    event_type: 'message.received.v1',
    schema_version: 1,
    aggregate_type: 'message',
    aggregate_id: messageId,
    aggregate_version: 1,
    correlation_id: randomUUID(),
    actor: { type: 'service', id: 'channel-gateway' },
    payload: { account_id: account.id, conversation_id: conversationId, provider: 'email' },
  });
}

function rememberUidl(tx: PoolClient, account: EmailAccount, uidl: string) {
  return tx.query(
    `INSERT INTO chnl.mail_uidl (tenant_id, account_id, uidl) VALUES ($1, $2, $3)
     ON CONFLICT DO NOTHING`,
    [account.tenantId, account.id, uidl],
  );
}
