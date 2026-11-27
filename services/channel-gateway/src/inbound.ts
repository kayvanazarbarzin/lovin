// Inbound path (ADR-005 §Channel 3, AT-03): validate the update, then one transaction that upserts
// the conversation, inserts the message under the unique (tenant, account, external id) index and
// writes `message.received.v1` only when the insert happened. Parallel duplicates race on that index:
// exactly one wins, the others see "duplicate" and emit nothing.
import { randomUUID } from 'node:crypto';
import { createEvent, writeOutbox } from '@lavin/events';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';

/** The part of a Telegram/Bale `Update` the PoC handles: text messages. */
export const updateSchema = z.object({
  update_id: z.number().int(),
  message: z
    .object({
      message_id: z.number().int(),
      date: z.number().int(),
      chat: z.object({ id: z.number().int(), type: z.string() }),
      from: z.object({ id: z.number().int(), is_bot: z.boolean().optional() }).optional(),
      text: z.string().max(4096).optional(),
    })
    .optional(),
});
export type Update = z.infer<typeof updateSchema>;
type Message = NonNullable<Update['message']>;

export interface ChannelAccount {
  id: string;
  tenantId: string;
}

async function upsertConversation(tx: PoolClient, account: ChannelAccount, message: Message) {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO chnl.conversation (tenant_id, account_id, external_chat_id, last_message_at)
     VALUES ($1, $2, $3, to_timestamp($4))
     ON CONFLICT (tenant_id, account_id, external_chat_id) DO UPDATE SET last_message_at =
       greatest(chnl.conversation.last_message_at, excluded.last_message_at)
     RETURNING id`,
    [account.tenantId, account.id, String(message.chat.id), message.date],
  );
  return rows[0]?.id ?? '';
}

async function insertMessage(
  tx: PoolClient,
  account: ChannelAccount,
  conversationId: string,
  message: Message,
) {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO chnl.message (tenant_id, conversation_id, account_id, direction, external_message_id,
       author_type, author_id, body, created_at)
     VALUES ($1, $2, $3, 'in', $4, 'contact', $5, $6, to_timestamp($7))
     ON CONFLICT (tenant_id, account_id, external_message_id) WHERE direction = 'in' DO NOTHING
     RETURNING id`,
    [
      account.tenantId,
      conversationId,
      account.id,
      `${message.chat.id}:${message.message_id}`,
      message.from ? String(message.from.id) : null,
      message.text ?? null,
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
    payload: { account_id: account.id, conversation_id: conversationId, provider: 'bale' },
  });
}

export async function receiveUpdate(pool: Pool, account: ChannelAccount, update: Update) {
  const message = update.message;
  if (!message) return { stored: false, ignored: true };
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
