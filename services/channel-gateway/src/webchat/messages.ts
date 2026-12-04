// Webchat read side and sender (T-208). A visitor reads only their own conversation (account +
// visitor id from the signed token). Replies from the inbox arrive as `message.send.requested.v1`
// with `channel: 'webchat'`: the claim stores the outbound row once per client_msg_id and the
// receipt is `sent` at once, because "delivery" is the widget fetching it.
import type { EventHandler } from '@lavin/events';
import type { Pool } from 'pg';
import { z } from 'zod';
import { claimOutbound, receipt } from '../claim.ts';

export interface VisitorMessage {
  id: string;
  direction: 'in' | 'out';
  text: string | null;
  at: string;
}

export async function visitorMessages(
  pool: Pool,
  account: { id: string; tenantId: string },
  input: { visitor: string; after?: string | undefined },
): Promise<VisitorMessage[]> {
  const { rows } = await pool.query<{
    id: string;
    direction: 'in' | 'out';
    body: string | null;
    at: Date;
  }>(
    `SELECT m.id, m.direction, m.body, m.created_at AS at
       FROM chnl.message m JOIN chnl.conversation c ON c.id = m.conversation_id
      WHERE c.tenant_id = $1 AND c.account_id = $2 AND c.external_chat_id = $3
        AND ($4::timestamptz IS NULL OR m.created_at > $4)
      ORDER BY m.created_at, m.id LIMIT 50`,
    [account.tenantId, account.id, input.visitor, input.after ?? null],
  );
  return rows.map((row) => ({
    id: row.id,
    direction: row.direction,
    text: row.body,
    at: row.at.toISOString(),
  }));
}

export const webchatSendSchema = z.object({
  channel: z.literal('webchat'),
  account_id: z.uuid(),
  /** The visitor id (conversation external chat id). */
  chat_id: z.uuid(),
  text: z.string().min(1).max(4096),
  client_msg_id: z.uuid(),
});
export type WebchatSend = z.input<typeof webchatSendSchema>;

/** Stores the reply for the widget; 'duplicate' when this client_msg_id was handled before. */
export async function sendWebchat(pool: Pool, input: WebchatSend): Promise<'sent' | 'duplicate'> {
  const request = webchatSendSchema.parse(input);
  const { rows } = await pool.query<{ tenant_id: string }>(
    "SELECT tenant_id FROM chnl.account WHERE id = $1 AND provider = 'webchat' AND status = 'active'",
    [request.account_id],
  );
  const tenantId = rows[0]?.tenant_id;
  if (!tenantId) throw new Error('webchat account not found or not active');
  const { messageId, send } = await claimOutbound(pool, {
    tenantId,
    accountId: request.account_id,
    externalChatId: request.chat_id,
    clientMsgId: request.client_msg_id,
    subject: null,
    text: request.text,
  });
  if (!send) return 'duplicate';
  await receipt(pool, messageId, { status: 'sent', providerRef: messageId });
  return 'sent';
}

export function webchatSendHandler(deps: { pool: Pool }): EventHandler {
  return async (event) => {
    if ((event.payload as { channel?: unknown }).channel !== 'webchat') return;
    await sendWebchat(deps.pool, event.payload as WebchatSend);
  };
}
