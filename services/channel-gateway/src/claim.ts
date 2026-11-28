// Outbound idempotency shared by the channel drivers (ADR-005 §Channel 4, AT-13): the message row
// and a `queued` receipt are committed under (conversation, client_msg_id) before the provider is
// called. A repeated request sends again only when the last attempt `failed`.
import type { Pool } from 'pg';

export interface OutboundClaim {
  tenantId: string;
  accountId: string;
  /** Recipient on the provider side: normalized email address or chat id. */
  externalChatId: string;
  clientMsgId: string;
  subject: string | null;
  text: string;
}

export type Claim = { messageId: string; send: boolean };

export async function claimOutbound(pool: Pool, request: OutboundClaim): Promise<Claim> {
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
      request.tenantId,
      request.accountId,
      request.externalChatId,
      request.clientMsgId,
      request.subject,
      request.text,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error('outbound message not claimed');
  if (row.created) await receipt(pool, row.id, { status: 'queued' });
  return { messageId: row.id, send: row.created || row.last === 'failed' };
}

export async function receipt(
  pool: Pool,
  messageId: string,
  entry: { status: string; providerRef?: string; error?: string },
) {
  await pool.query(
    'INSERT INTO chnl.delivery_receipt (message_id, status, provider_ref, error) VALUES ($1, $2, $3, $4)',
    [messageId, entry.status, entry.providerRef ?? null, entry.error?.slice(0, 500) ?? null],
  );
}
