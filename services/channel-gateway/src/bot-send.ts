// Outbound Bot API text for Bale and Telegram (ADR-005 §Channel 4): only from
// `message.send.requested.v1` with `channel: 'bale' | 'telegram'`. Same idempotency as email
// (claim.ts): a duplicate request never reaches the provider twice; a failed attempt is recorded
// and thrown, so the consumer retries it with backoff without holding up other channels. The bot
// token is the account's `credential_ref` secret; calls go through the tenant's proxy when the
// admin picked this provider (`channels.proxy`).
import type { EventHandler } from '@lavin/events';
import { readSecret, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { BotProvider } from './bot-api.ts';
import { botConnector } from './bot-connector.ts';
import { claimOutbound, receipt } from './claim.ts';
import { capabilityRefusal, type CapabilityMatrix, type ChannelConnector } from './connector.ts';
import { proxyDispatcher } from './proxy.ts';

export const botSendSchema = z.object({
  channel: z.enum(['bale', 'telegram']),
  account_id: z.uuid(),
  chat_id: z.string().regex(/^-?\d{1,20}$/),
  text: z.string().min(1).max(4096),
  /** Caller-chosen idempotency key. */
  client_msg_id: z.uuid(),
});
export type BotSend = z.infer<typeof botSendSchema>;

export interface BotSendDeps {
  pool: Pool;
  kek: Kek;
  /** Bot API base URL per provider; default the public API. */
  baseUrls?: Partial<Record<BotProvider, string>>;
}

export class BotAccountError extends Error {}

export interface BotAccount {
  tenantId: string;
  provider: BotProvider;
  capabilities: CapabilityMatrix;
  connector: ChannelConnector;
}

/** The active account of `provider`, with its connector (token + tenant proxy). */
export async function loadBotAccount(
  deps: BotSendDeps,
  input: { accountId: string; provider: BotProvider },
): Promise<BotAccount> {
  const { rows } = await deps.pool.query<{
    tenant_id: string;
    name: string;
    capabilities: CapabilityMatrix;
  }>(
    `SELECT a.tenant_id, c.name, a.capabilities FROM chnl.account a
       JOIN conf.secret_ref c ON c.id = a.credential_ref AND c.revoked_at IS NULL
      WHERE a.id = $1 AND a.provider = $2 AND a.status = 'active'`,
    [input.accountId, input.provider],
  );
  const row = rows[0];
  if (!row) throw new BotAccountError(`${input.provider} account not found or not active`);
  const tenantId = row.tenant_id;
  const token = await readSecret(deps.pool, deps.kek, { tenantId, name: row.name });
  if (!token) throw new BotAccountError(`${input.provider} account secret missing`);
  const connector = botConnector({
    provider: input.provider,
    token,
    baseUrl: deps.baseUrls?.[input.provider],
    dispatcher: await proxyDispatcher(deps, tenantId, input.provider),
  });
  return { tenantId, provider: input.provider, capabilities: row.capabilities, connector };
}

export async function sendBot(
  deps: BotSendDeps,
  request: BotSend,
): Promise<'sent' | 'duplicate' | 'unsupported'> {
  const account = await loadBotAccount(deps, {
    accountId: request.account_id,
    provider: request.channel,
  });
  const { messageId, send } = await claimOutbound(deps.pool, {
    tenantId: account.tenantId,
    accountId: request.account_id,
    externalChatId: request.chat_id,
    clientMsgId: request.client_msg_id,
    subject: null,
    text: request.text,
  });
  if (!send) return 'duplicate';
  const refused = capabilityRefusal(account.connector, account.capabilities, 'text');
  if (refused) {
    await receipt(deps.pool, messageId, { status: 'unsupported', error: refused });
    return 'unsupported';
  }
  try {
    const { providerRef } = await account.connector.sendText({
      to: request.chat_id,
      text: request.text,
    });
    await receipt(deps.pool, messageId, { status: 'sent', providerRef });
    return 'sent';
  } catch (error) {
    // Connector errors carry only provider, method and the API's description, never the token.
    await receipt(deps.pool, messageId, { status: 'failed', error: (error as Error).message });
    throw error;
  }
}

/** Consumer handler for one provider; requests for other channels are left to their drivers. */
export function botSendHandler(deps: BotSendDeps, provider: BotProvider): EventHandler {
  return async (event) => {
    if ((event.payload as { channel?: unknown }).channel !== provider) return;
    await sendBot(deps, botSendSchema.parse(event.payload));
  };
}
