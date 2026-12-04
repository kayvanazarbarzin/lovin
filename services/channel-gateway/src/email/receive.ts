// Inbound email (ADR-005 §Channel 3 for IMAP): unseen INBOX mail → one transaction per message that
// upserts the sender's conversation, inserts the message under the unique (tenant, account, external id)
// index (external id = Message-ID, else IMAP uidvalidity:uid) and writes `message.received.v1` only when
// the insert happened. The mail is flagged \Seen after it is stored, so a crash in between re-reads it
// and the index turns the second copy into a duplicate.
import { randomUUID } from 'node:crypto';
import { createEvent, writeOutbox } from '@lavin/events';
import type { Kek } from '@lavin/settings';
import { ImapFlow, type FetchMessageObject } from 'imapflow';
import { simpleParser, type ParsedMail } from 'mailparser';
import type { Pool } from 'pg';
import {
  EmailAccountError,
  loadEmailAccount,
  normalizeAddress,
  type EmailAccount,
} from './account.ts';

/** Larger mails are stored from the envelope only (bounded memory per poll). */
export const MAX_MAIL_BYTES = 25 * 1024 * 1024;
const MAX_BODY_CHARS = 100_000;

interface InboundMail {
  externalId: string;
  from: string;
  subject: string | null;
  text: string | null;
  attachments: { filename: string | null; content_type: string; size: number }[];
  date: Date;
}

function toInbound(parsed: ParsedMail, fallbackId: string): InboundMail | null {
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

async function store(pool: Pool, account: EmailAccount, mail: InboundMail): Promise<boolean> {
  const tx = await pool.connect();
  try {
    await tx.query('BEGIN');
    const { rows } = await tx.query<{ id: string; conversation_id: string }>(
      `WITH conversation AS (
         INSERT INTO chnl.conversation (tenant_id, account_id, external_chat_id, last_message_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, account_id, external_chat_id) DO UPDATE SET last_message_at =
           greatest(chnl.conversation.last_message_at, excluded.last_message_at)
         RETURNING id)
       INSERT INTO chnl.message (tenant_id, conversation_id, account_id, direction, external_message_id,
         author_type, author_id, subject, body, attachments, created_at)
       SELECT $1, id, $2, 'in', $5, 'contact', $3, $6, $7, $8, $4 FROM conversation
       ON CONFLICT (tenant_id, account_id, external_message_id) WHERE direction = 'in' DO NOTHING
       RETURNING id, conversation_id`,
      [
        account.tenantId,
        account.id,
        mail.from,
        mail.date,
        mail.externalId,
        mail.subject,
        mail.text,
        JSON.stringify(mail.attachments),
      ],
    );
    const row = rows[0];
    if (row) await writeOutbox(tx, received(account, row.id, row.conversation_id));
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

function openMailbox(account: EmailAccount) {
  const { imap } = account.settings;
  return new ImapFlow({
    host: imap.host,
    port: imap.port,
    secure: imap.secure,
    auth: { user: imap.user, pass: imap.password },
    logger: false,
  });
}

type Unseen = Pick<FetchMessageObject, 'uid' | 'size' | 'envelope'>;

/** Oversized mail is kept as a header-only message so nobody loses it; the body stays on the server. */
function fromEnvelope(unseen: Unseen, fallbackId: string): InboundMail | null {
  const from = unseen.envelope?.from?.[0]?.address;
  if (!from) return null;
  return {
    externalId: unseen.envelope?.messageId ?? fallbackId,
    from: normalizeAddress(from),
    subject: unseen.envelope?.subject ?? null,
    text: null,
    attachments: [],
    date: new Date(unseen.envelope?.date ?? Date.now()),
  };
}

async function read(client: ImapFlow, unseen: Unseen, uidValidity: bigint) {
  const fallbackId = `imap:${uidValidity}:${unseen.uid}`;
  if ((unseen.size ?? 0) > MAX_MAIL_BYTES) return fromEnvelope(unseen, fallbackId);
  const fetched = await client.fetchOne(String(unseen.uid), { source: true }, { uid: true });
  if (!fetched || !fetched.source) return null;
  return toInbound(await simpleParser(fetched.source), fallbackId);
}

/** One poll of the account's INBOX: counts of stored, duplicate and skipped (no sender) mails. */
export async function pollMailbox(pool: Pool, kek: Kek, accountId: string) {
  const account = await loadEmailAccount(pool, kek, { id: accountId });
  if (!account) throw new EmailAccountError('email account not found or not active');
  const client = openMailbox(account);
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  try {
    return await storeUnseen(pool, account, client);
  } finally {
    lock.release();
    await client.logout();
  }
}

async function storeUnseen(pool: Pool, account: EmailAccount, client: ImapFlow) {
  const result = { stored: 0, duplicates: 0, skipped: 0 };
  const uidValidity = client.mailbox === false ? 0n : client.mailbox.uidValidity;
  const unseen: Unseen[] = [];
  // imapflow cannot run other commands while a fetch is streaming: collect first.
  const query = { uid: true, size: true, envelope: true } as const;
  for await (const message of client.fetch({ seen: false }, query, { uid: true }))
    unseen.push(message);
  for (const message of unseen) {
    const mail = await read(client, message, uidValidity);
    // No sender address: left unseen on the server for a person to look at.
    if (!mail) {
      result.skipped += 1;
      continue;
    }
    if (await store(pool, account, mail)) result.stored += 1;
    else result.duplicates += 1;
    await client.messageFlagsAdd(String(message.uid), ['\\Seen'], { uid: true });
  }
  return result;
}

/** One poll of every active email account (worker job, T-206). A failing mailbox does not stop the
 * others; the failures are thrown together at the end so the job reports them. */
export async function pollMailboxes(pool: Pool, kek: Kek): Promise<number> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM chnl.account
      WHERE provider = 'email' AND mode = 'polling' AND status = 'active' ORDER BY id`,
  );
  let stored = 0;
  const failed: string[] = [];
  for (const row of rows) {
    try {
      stored += (await pollMailbox(pool, kek, row.id)).stored;
    } catch {
      failed.push(row.id);
    }
  }
  if (failed.length) throw new Error(`IMAP poll failed for accounts ${failed.join(', ')}`);
  return stored;
}
