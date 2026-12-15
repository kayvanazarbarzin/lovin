// Outbound bot messages for Bale, Telegram, Rubika, plugin adapters (ADR-005 §Channel 4, T-548) and
// SMS through Kavenegar or an admin-defined panel (T-531): only from `message.send.requested.v1` with
// that `channel`. Same idempotency as email
// (claim.ts): a duplicate request never reaches the provider twice; a failed attempt is recorded
// and thrown, so the consumer retries it with backoff without holding up other channels. The bot
// token is the account's `credential_ref` secret; calls go through the tenant's proxy when the
// admin picked this provider (`channels.proxy`). With a throttle, each send takes a token of the
// account's bucket and passes the channel's circuit breaker first (T-212).
import type { EventHandler } from '@lavin/events';
import { readIntegrationEndpoints, readSecret, type Kek } from '@lavin/settings';
import type { ObjectStore } from '@lavin/files';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { BotProvider } from './bot-api.ts';
import { botConnector, type BotConnectorOptions } from './bot-connector.ts';
import { claimOutbound, receipt } from './claim.ts';
import { loadKavenegarAccount } from './kavenegar/account.ts';
import { loadSmsHttpAccount } from './sms-http/account.ts';
import { capabilityRefusal, type CapabilityMatrix, type ChannelConnector } from './connector.ts';
import { loadPluginAccount, type PluginAccountDeps } from './plugin/account.ts';
import { PLUGIN_ID_TEXT } from './plugin/connector.ts';
import { proxyDispatcher } from './proxy.ts';
import { rubikaConnector } from './rubika/connector.ts';
import { admitSend, type ChannelThrottle, type Permit } from './throttle.ts';

/** Providers that send through this module (Rubika, plugins and the SMS panels have their own API,
 * same contract). */
export type SendProvider = BotProvider | 'rubika' | 'plugin' | 'kavenegar' | 'sms_http';

const BOT_CHAT = /^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{3,31}|[A-Za-z][A-Za-z0-9]{7,63})$/;
/** A Bale/Telegram/Rubika chat id or public `@channel` name, for callers that store a target. */
export const botChatId = z.string().regex(BOT_CHAT);
/** An SMS conversation's chat id: the customer's number in E.164. */
const PHONE_CHAT = /^\+\d{8,15}$/;
const chatPattern = (channel: SendProvider) => {
  if (channel === 'plugin') return PLUGIN_ID_TEXT;
  return channel === 'kavenegar' || channel === 'sms_http' ? PHONE_CHAT : BOT_CHAT;
};

export const botSendSchema = z
  .object({
    channel: z.enum(['bale', 'telegram', 'rubika', 'plugin', 'kavenegar', 'sms_http']),
    account_id: z.uuid(),
    /** Chat id (Bot API: number; Rubika: letters and digits), or for `target: 'channel'` also a
     * public `@channel` name; for a plugin, its recipient id (docs/api/plugin-adapter.yaml); for
     * an SMS channel, the number in E.164. */
    chat_id: z.string().max(200),
    /** `channel` = a post in a channel (AT-04): needs the verified `channel_post` capability. */
    target: z.enum(['chat', 'channel']).default('chat'),
    text: z.string().min(1).max(4096),
    /** A stored file (packages/files) of the same tenant, sent with `text` as caption. */
    attachment: z
      .object({
        object_key: z.string().min(1).max(500),
        name: z.string().min(1).max(255),
        content_type: z.string().min(1).max(100),
      })
      .optional(),
    /** Caller-chosen idempotency key. */
    client_msg_id: z.uuid(),
  })
  .refine((send) => chatPattern(send.channel).test(send.chat_id), {
    message: 'invalid chat id',
    path: ['chat_id'],
  });
export type BotSend = z.input<typeof botSendSchema>;
export type BotSendResult = 'sent' | 'duplicate' | 'unsupported' | 'manual_handoff';

export interface BotSendDeps extends PluginAccountDeps {
  pool: Pool;
  kek: Kek;
  /** File store for outbound attachments; without it media sends are `unsupported`. */
  store?: ObjectStore;
  /** Bot API base URL per provider from `.env`; the active `channels.bot_api_urls` wins (T-350);
   * neither = the public API. */
  baseUrls?: Partial<Record<SendProvider, string>>;
  /** Valkey rate limit + circuit breaker (T-212); without it sends are not throttled. */
  throttle?: ChannelThrottle | undefined;
  /** `host:port` entries an admin-defined SMS panel may reach on http or private addresses. */
  internalHosts?: readonly string[] | undefined;
}

export class BotAccountError extends Error {}

export interface BotAccount {
  tenantId: string;
  provider: SendProvider;
  capabilities: CapabilityMatrix;
  connector: ChannelConnector;
  /** For API calls outside the contract (file download, channel check, polling). */
  options: Omit<BotConnectorOptions, 'provider'>;
  /** The plugin behind a plugin account: it names the account's circuit breaker (T-548). */
  pluginId?: string | undefined;
}

/** A plugin-driven account (T-548): only while the plugin is enabled for its tenant. */
async function loadPluginBotAccount(deps: BotSendDeps, accountId: string): Promise<BotAccount> {
  const account = await loadPluginAccount(deps, accountId);
  if (!account) throw new BotAccountError('plugin account not found, not active or not enabled');
  const { tenantId, capabilities, connector, pluginId } = account;
  // No Bot API calls go to a plugin, so its secret never lands where URLs are built from `token`.
  const options = { token: '', baseUrl: account.baseUrl };
  return { tenantId, provider: 'plugin', capabilities, connector, options, pluginId };
}

/** A Kavenegar SMS account (T-531); its API key never lands where Bot API URLs are built. */
async function loadKavenegarBotAccount(deps: BotSendDeps, accountId: string): Promise<BotAccount> {
  const baseUrl = deps.baseUrls?.kavenegar;
  const account = await loadKavenegarAccount(
    { pool: deps.pool, kek: deps.kek, baseUrl },
    accountId,
  );
  if (!account) throw new BotAccountError('kavenegar account not found, not active or invalid');
  const { tenantId, capabilities, connector } = account;
  return {
    tenantId,
    provider: 'kavenegar',
    capabilities,
    connector,
    options: { token: '', baseUrl },
  };
}

/** An admin-defined SMS panel account (T-531); no tenant proxy, the panel's own address guard. */
async function loadSmsHttpBotAccount(deps: BotSendDeps, accountId: string): Promise<BotAccount> {
  const account = await loadSmsHttpAccount(deps, accountId);
  if (!account) throw new BotAccountError('sms_http account not found, not active or invalid');
  const { tenantId, capabilities, connector } = account;
  return { tenantId, provider: 'sms_http', capabilities, connector, options: { token: '' } };
}

/** The active account of `provider`, with its connector (token + tenant proxy). */
export async function loadBotAccount(
  deps: BotSendDeps,
  input: { accountId: string; provider: SendProvider },
): Promise<BotAccount> {
  if (input.provider === 'plugin') return loadPluginBotAccount(deps, input.accountId);
  if (input.provider === 'kavenegar') return loadKavenegarBotAccount(deps, input.accountId);
  if (input.provider === 'sms_http') return loadSmsHttpBotAccount(deps, input.accountId);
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
  const active = (await readIntegrationEndpoints(deps.pool)).botApiUrls[input.provider];
  const options = {
    token,
    baseUrl: active ?? deps.baseUrls?.[input.provider],
    dispatcher: await proxyDispatcher(deps, tenantId, input.provider),
  };
  const connector =
    input.provider === 'rubika'
      ? rubikaConnector(options)
      : botConnector({ ...options, provider: input.provider });
  return { tenantId, provider: input.provider, capabilities: row.capabilities, connector, options };
}

type Refusal = { status: 'unsupported' | 'manual_handoff'; error: string };

/** Why this request may not go out on this account, or null. */
function refusalOf(deps: BotSendDeps, account: BotAccount, request: BotSend): Refusal | null {
  const { connector, capabilities } = account;
  if (request.target === 'channel') {
    const refused = capabilityRefusal(connector, capabilities, 'channel_post');
    if (refused) return { status: 'manual_handoff', error: refused };
  }
  const refused = capabilityRefusal(connector, capabilities, 'text');
  if (refused) return { status: 'unsupported', error: refused };
  if (!request.attachment) return null;
  const media = capabilityRefusal(connector, capabilities, 'media');
  if (media) return { status: 'unsupported', error: media };
  if (!deps.store) return { status: 'unsupported', error: 'UNSUPPORTED_CAPABILITY: media' };
  // Only the tenant's own files: keys are `<tenant id>/...` (packages/files convention).
  if (!request.attachment.object_key.startsWith(`${account.tenantId}/`))
    return { status: 'unsupported', error: 'attachment outside the tenant' };
  return null;
}

async function deliver(deps: BotSendDeps, account: BotAccount, request: BotSend) {
  const { attachment } = request;
  const common = { to: request.chat_id, clientMsgId: request.client_msg_id };
  if (!attachment || !deps.store)
    return account.connector.sendText({ ...common, text: request.text });
  const content = await deps.store.get(attachment.object_key);
  const file = { name: attachment.name, contentType: attachment.content_type, content };
  return account.connector.sendMedia({ ...common, caption: request.text, file });
}

/** Sends one claimed message, recording the real receipt. A failure is thrown so the consumer
 * retries it, deferred instead when the channel's breaker is open (T-212). */
async function sendClaimed(
  deps: BotSendDeps,
  claimed: { account: BotAccount; request: BotSend; messageId: string; permit: Permit },
): Promise<BotSendResult> {
  const { account, request, messageId, permit } = claimed;
  const refusal = refusalOf(deps, account, request);
  if (refusal) {
    await receipt(deps.pool, messageId, refusal);
    return refusal.status;
  }
  try {
    const { providerRef } = await deliver(deps, account, request);
    await receipt(deps.pool, messageId, { status: 'sent', providerRef });
    await permit.succeeded();
    return 'sent';
  } catch (error) {
    // Connector errors carry only provider, method and the API's description, never the token.
    await receipt(deps.pool, messageId, { status: 'failed', error: (error as Error).message });
    throw await permit.failed(error);
  }
}

export async function sendBot(deps: BotSendDeps, input: BotSend): Promise<BotSendResult> {
  const request = botSendSchema.parse(input);
  const account = await loadBotAccount(deps, {
    accountId: request.account_id,
    provider: request.channel,
  });
  // Before the claim: a deferred request must still find no `queued` receipt when it comes back.
  const permit = await admitSend(deps.throttle, deps.pool, {
    tenantId: account.tenantId,
    provider: request.channel,
    accountId: request.account_id,
    scope: account.pluginId,
  });
  try {
    const { messageId, send } = await claimOutbound(deps.pool, {
      tenantId: account.tenantId,
      accountId: request.account_id,
      externalChatId: request.chat_id,
      clientMsgId: request.client_msg_id,
      subject: null,
      text: request.text,
    });
    if (!send) return 'duplicate';
    return await sendClaimed(deps, { account, request, messageId, permit });
  } finally {
    await permit.release();
  }
}

/** Consumer handler for one provider; requests for other channels are left to their drivers. */
export function botSendHandler(deps: BotSendDeps, provider: SendProvider): EventHandler {
  return async (event) => {
    if ((event.payload as { channel?: unknown }).channel !== provider) return;
    await sendBot(deps, event.payload as BotSend);
  };
}
