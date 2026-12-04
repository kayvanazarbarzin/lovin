// Outbound Bale text (ADR-005 §Channel 4): only from `message.send.requested.v1` with
// `channel: 'bale'`. Same idempotency as email (claim.ts): a duplicate request never reaches Bale
// twice; a failed attempt is recorded and thrown, so the consumer retries it with backoff without
// holding up other channels. The bot token is the account's `credential_ref` secret.
import type { EventHandler } from '@lavin/events';
import { readSecret, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { z } from 'zod';
import { BaleError } from './bale.ts';
import { baleConnector } from './bale-connector.ts';
import { claimOutbound, receipt } from './claim.ts';
import { capabilityRefusal, type CapabilityMatrix } from './connector.ts';

export const baleSendSchema = z.object({
  channel: z.literal('bale'),
  account_id: z.uuid(),
  chat_id: z.string().regex(/^-?\d{1,20}$/),
  text: z.string().min(1).max(4096),
  /** Caller-chosen idempotency key. */
  client_msg_id: z.uuid(),
});
export type BaleSend = z.infer<typeof baleSendSchema>;

export interface BaleSendDeps {
  pool: Pool;
  kek: Kek;
  /** Bot API base URL; default tapi.bale.ai. */
  baseUrl?: string;
}

export class BaleAccountError extends Error {}

async function botToken(deps: BaleSendDeps, accountId: string) {
  const { rows } = await deps.pool.query<{
    tenant_id: string;
    name: string;
    capabilities: CapabilityMatrix;
  }>(
    `SELECT a.tenant_id, c.name, a.capabilities FROM chnl.account a
       JOIN conf.secret_ref c ON c.id = a.credential_ref AND c.revoked_at IS NULL
      WHERE a.id = $1 AND a.provider = 'bale' AND a.status = 'active'`,
    [accountId],
  );
  const row = rows[0];
  if (!row) throw new BaleAccountError('bale account not found or not active');
  const token = await readSecret(deps.pool, deps.kek, { tenantId: row.tenant_id, name: row.name });
  if (!token) throw new BaleAccountError('bale account secret missing');
  return { tenantId: row.tenant_id, token, capabilities: row.capabilities };
}

export async function sendBale(
  deps: BaleSendDeps,
  request: BaleSend,
): Promise<'sent' | 'duplicate' | 'unsupported'> {
  const account = await botToken(deps, request.account_id);
  const { messageId, send } = await claimOutbound(deps.pool, {
    tenantId: account.tenantId,
    accountId: request.account_id,
    externalChatId: request.chat_id,
    clientMsgId: request.client_msg_id,
    subject: null,
    text: request.text,
  });
  if (!send) return 'duplicate';
  const connector = baleConnector({
    token: account.token,
    ...(deps.baseUrl ? { baseUrl: deps.baseUrl } : {}),
  });
  const refused = capabilityRefusal(connector, account.capabilities, 'text');
  if (refused) {
    await receipt(deps.pool, messageId, { status: 'unsupported', error: refused });
    return 'unsupported';
  }
  try {
    const { providerRef } = await connector.sendText({ to: request.chat_id, text: request.text });
    await receipt(deps.pool, messageId, { status: 'sent', providerRef });
    return 'sent';
  } catch (error) {
    // The connector's errors carry only the method and Bale's description, never the token.
    const reason = error instanceof Error ? error.message : 'Bale send failed';
    await receipt(deps.pool, messageId, { status: 'failed', error: reason });
    throw error instanceof BaleError ? error : new Error(reason);
  }
}

/** Consumer handler; requests for other channels are left to their drivers. */
export function baleSendHandler(deps: BaleSendDeps): EventHandler {
  return async (event) => {
    if ((event.payload as { channel?: unknown }).channel !== 'bale') return;
    await sendBale(deps, baleSendSchema.parse(event.payload));
  };
}
