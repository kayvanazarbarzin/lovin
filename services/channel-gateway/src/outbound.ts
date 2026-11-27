// Outbound text (ADR-005 §Channel 4, AT-13 groundwork): the message row and a `queued` receipt are
// written first under the (conversation, client_msg_id) key; a retry with the same key never calls
// Bale again. The provider result becomes a real receipt (`sent` + provider message id, or `failed`).
import type { Pool } from 'pg';
import { BaleError, type BaleApi } from './bale.ts';
import type { ChannelAccount } from './inbound.ts';

export interface SendText {
  account: ChannelAccount;
  conversationId: string;
  chatId: string;
  text: string;
  /** Caller-chosen idempotency key (UUID). */
  clientMsgId: string;
}

async function claim(pool: Pool, input: SendText): Promise<string | null> {
  const { rows } = await pool.query<{ id: string }>(
    `WITH message AS (
       INSERT INTO chnl.message (tenant_id, conversation_id, account_id, direction, client_msg_id, author_type, body)
       VALUES ($1, $2, $3, 'out', $4, 'agent', $5)
       ON CONFLICT (conversation_id, client_msg_id) WHERE client_msg_id IS NOT NULL DO NOTHING
       RETURNING id)
     INSERT INTO chnl.delivery_receipt (message_id, status) SELECT id, 'queued' FROM message RETURNING message_id AS id`,
    [input.account.tenantId, input.conversationId, input.account.id, input.clientMsgId, input.text],
  );
  return rows[0]?.id ?? null;
}

export async function sendText(pool: Pool, api: BaleApi, input: SendText) {
  const messageId = await claim(pool, input);
  if (!messageId) return { status: 'duplicate' as const };
  try {
    const sent = await api.sendMessage(input.chatId, input.text);
    await pool.query(
      "INSERT INTO chnl.delivery_receipt (message_id, status, provider_ref) VALUES ($1, 'sent', $2)",
      [messageId, String(sent.message_id)],
    );
    return { status: 'sent' as const, messageId };
  } catch (error) {
    const reason = error instanceof BaleError ? error.message : 'send failed';
    await pool.query(
      "INSERT INTO chnl.delivery_receipt (message_id, status, error) VALUES ($1, 'failed', $2)",
      [messageId, reason.slice(0, 500)],
    );
    return { status: 'failed' as const, messageId };
  }
}
