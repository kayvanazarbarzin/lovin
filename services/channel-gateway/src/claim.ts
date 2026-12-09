// Outbound idempotency shared by the channel drivers (ADR-005 §Channel 4, AT-13): the message row
// and a `queued` receipt are committed under (conversation, client_msg_id) before the provider is
// called. A repeated request sends again only when the last attempt `failed`. A row without any
// receipt was written by the inbox (T-209: agent reply, same transaction as the send request) and is
// sent on its first claim; the receipt is inserted under the row lock, so only one claim sends it.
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
  if (!row.created && row.last === null)
    return { messageId: row.id, send: await queueFirst(pool, row.id) };
  return { messageId: row.id, send: row.created || row.last === 'failed' };
}

/** `queued` receipt for a pre-written message; false when another claim got there first. The
 * existence check runs after the row lock, in a fresh statement snapshot. */
async function queueFirst(pool: Pool, messageId: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT 1 FROM chnl.message WHERE id = $1 FOR UPDATE', [messageId]);
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO chnl.delivery_receipt (message_id, status)
       SELECT $1, 'queued' WHERE NOT EXISTS
         (SELECT 1 FROM chnl.delivery_receipt WHERE message_id = $1)
       RETURNING id`,
      [messageId],
    );
    await client.query('COMMIT');
    return rows.length === 1;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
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

export interface OutboundReceipt {
  status: string;
  providerRef: string | null;
  error: string | null;
}

/** Newest receipt of the outbound message an account sent to `chatId` under `clientMsgId` (with the
 * provider reference of its send, also once delivered/read), or null when no such message exists
 * yet: how a caller that only wrote the send request learns its fate. */
export async function outboundReceipt(
  db: Pick<Pool, 'query'>,
  input: { tenantId: string; accountId: string; chatId: string; clientMsgId: string },
): Promise<OutboundReceipt | null> {
  const { rows } = await db.query<OutboundReceipt>(
    `SELECT r.status, r.error,
            (SELECT y.provider_ref FROM chnl.delivery_receipt y
              WHERE y.message_id = m.id AND y.provider_ref IS NOT NULL
              ORDER BY y.at DESC, y.id DESC LIMIT 1) AS "providerRef"
       FROM chnl.conversation c
       JOIN chnl.message m ON m.conversation_id = c.id AND m.client_msg_id = $4
       JOIN LATERAL (SELECT status, error FROM chnl.delivery_receipt x
                      WHERE x.message_id = m.id ORDER BY x.at DESC, x.id DESC LIMIT 1) r ON true
      WHERE c.tenant_id = $1 AND c.account_id = $2 AND c.external_chat_id = $3`,
    [input.tenantId, input.accountId, input.chatId, input.clientMsgId],
  );
  return rows[0] ?? null;
}
