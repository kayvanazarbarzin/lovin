// Inbound path (ADR-005 §Channel 3, AT-03): validate the update, then one transaction that upserts
// the conversation, inserts the message under the unique (tenant, account, external id) index and
// writes `message.received.v1` only when the insert happened. Parallel duplicates race on that index:
// exactly one wins, the others see "duplicate" and emit nothing.
import { randomUUID } from 'node:crypto';
import { createEvent, writeOutbox } from '@lavin/events';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';

const fileId = z.string().min(1).max(200);
/** Inbound media is kept as provider file references; fetching the bytes into storage (with the
 * AV policy) is T-204's media pipeline. */
const photoSize = z.object({ file_id: fileId, file_size: z.number().int().optional() });
const document = z.object({
  file_id: fileId,
  file_name: z.string().max(255).optional(),
  mime_type: z.string().max(100).optional(),
  file_size: z.number().int().optional(),
});

/** The part of a Telegram/Bale `Update` handled: text, photo and document messages. */
export const updateSchema = z.object({
  update_id: z.number().int(),
  message: z
    .object({
      message_id: z.number().int(),
      date: z.number().int(),
      chat: z.object({ id: z.number().int(), type: z.string() }),
      from: z.object({ id: z.number().int(), is_bot: z.boolean().optional() }).optional(),
      text: z.string().max(4096).optional(),
      caption: z.string().max(1024).optional(),
      photo: z.array(photoSize).max(10).optional(),
      document: document.optional(),
      /** A shared phone number ("share contact"); identity resolution reads it (T-207). */
      contact: z
        .object({
          phone_number: z.string().max(32),
          user_id: z.number().int().optional(),
        })
        .optional(),
    })
    .optional(),
});
export type Update = z.infer<typeof updateSchema>;
type Message = NonNullable<Update['message']>;

export interface ChannelAccount {
  id: string;
  tenantId: string;
  provider: 'bale' | 'telegram' | 'rubika' | 'webchat' | 'plugin' | 'kavenegar' | 'sms_http';
}

/** One inbound message in provider-neutral form: webhook and polling of every Bot API provider
 * end here, so the same message always produces the same rows. */
export interface InboundMessage {
  chatId: string;
  /** Unique per account: `<chat>:<provider message id>`. */
  externalId: string;
  senderId: string | null;
  text: string | null;
  attachments: object[];
  /** Unix seconds. */
  date: number;
}

/** The largest photo size (last in the array), the document, or a shared contact's phone. */
function attachmentsOf(message: Message) {
  if (message.contact)
    return [
      {
        kind: 'contact',
        phone: message.contact.phone_number,
        // Only the sender's own number counts as theirs; a forwarded card is someone else.
        own: message.contact.user_id === undefined || message.contact.user_id === message.from?.id,
      },
    ];
  const photo = message.photo?.at(-1);
  if (photo)
    return [{ kind: 'photo', provider_file_id: photo.file_id, size: photo.file_size ?? null }];
  const file = message.document;
  if (!file) return [];
  return [
    {
      kind: 'document',
      provider_file_id: file.file_id,
      name: file.file_name ?? null,
      content_type: file.mime_type ?? null,
      size: file.file_size ?? null,
    },
  ];
}

async function upsertConversation(
  tx: PoolClient,
  account: ChannelAccount,
  message: InboundMessage,
) {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO chnl.conversation (tenant_id, account_id, external_chat_id, last_message_at)
     VALUES ($1, $2, $3, to_timestamp($4))
     ON CONFLICT (tenant_id, account_id, external_chat_id) DO UPDATE SET last_message_at =
       greatest(chnl.conversation.last_message_at, excluded.last_message_at)
     RETURNING id`,
    [account.tenantId, account.id, message.chatId, message.date],
  );
  return rows[0]?.id ?? '';
}

async function insertMessage(
  tx: PoolClient,
  account: ChannelAccount,
  conversationId: string,
  message: InboundMessage,
) {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO chnl.message (tenant_id, conversation_id, account_id, direction, external_message_id,
       author_type, author_id, body, attachments, created_at)
     VALUES ($1, $2, $3, 'in', $4, 'contact', $5, $6, $7, to_timestamp($8))
     ON CONFLICT (tenant_id, account_id, external_message_id) WHERE direction = 'in' DO NOTHING
     RETURNING id`,
    [
      account.tenantId,
      conversationId,
      account.id,
      message.externalId,
      message.senderId,
      message.text,
      JSON.stringify(message.attachments),
      message.date,
    ],
  );
  return rows[0]?.id;
}

function received(account: ChannelAccount, messageId: string, conversationId: string) {
  return createEvent({
    tenant_id: account.tenantId,
    event_type: 'message.received.v1',
    schema_version: 1,
    aggregate_type: 'message',
    aggregate_id: messageId,
    aggregate_version: 1,
    correlation_id: randomUUID(),
    actor: { type: 'service', id: 'channel-gateway' },
    payload: {
      account_id: account.id,
      conversation_id: conversationId,
      provider: account.provider,
    },
  });
}

/** Telegram/Bale `Update` → InboundMessage; null when it carries no message. */
export function fromBotUpdate(update: Update): InboundMessage | null {
  const message = update.message;
  if (!message) return null;
  return {
    chatId: String(message.chat.id),
    externalId: `${message.chat.id}:${message.message_id}`,
    senderId: message.from ? String(message.from.id) : null,
    text: message.text ?? message.caption ?? null,
    attachments: attachmentsOf(message),
    date: message.date,
  };
}

export async function storeInbound(pool: Pool, account: ChannelAccount, message: InboundMessage) {
  const tx = await pool.connect();
  try {
    await tx.query('BEGIN');
    const conversationId = await upsertConversation(tx, account, message);
    const messageId = await insertMessage(tx, account, conversationId, message);
    if (messageId) await writeOutbox(tx, received(account, messageId, conversationId));
    await tx.query('COMMIT');
    return { stored: Boolean(messageId), ignored: false };
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}

export async function receiveUpdate(pool: Pool, account: ChannelAccount, update: Update) {
  const message = fromBotUpdate(update);
  if (!message) return { stored: false, ignored: true };
  return storeInbound(pool, account, message);
}
