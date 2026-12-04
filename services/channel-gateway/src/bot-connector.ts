// Bale and Telegram behind the ChannelConnector contract (ADR-005 §Channel 1–2): one Bot API code
// path, base URL per provider: text and media in/out, webhook, channel posts. Channel posts are only
// usable after `channelPostCheck` proved the bot is an admin allowed to post there (§6). The bot
// token is the account's `credential_ref` secret; the webhook secret header is checked in constant
// time before the body is parsed.
import { timingSafeEqual } from 'node:crypto';
import type { Dispatcher } from 'undici';
import { botApi, BotApiError, type BotProvider } from './bot-api.ts';
import { rateLimitWait, type Capability, type ChannelConnector, type Health } from './connector.ts';
import { updateSchema, type Update } from './inbound.ts';

export const SECRET_HEADER = 'x-telegram-bot-api-secret-token';
const CAPABILITIES: readonly Capability[] = ['text', 'media', 'webhook', 'channel_post'];

function sameSecret(expected: string, given: string | string[] | undefined): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** BotApiError carries only provider, method and the API's description, never the token URL. */
function asSafeError(error: unknown): Error {
  return error instanceof BotApiError ? error : new Error('Bot API request failed');
}

async function sent(call: Promise<{ message_id: number }>) {
  try {
    return { providerRef: String((await call).message_id) };
  } catch (error) {
    throw asSafeError(error);
  }
}

/** The inbound half needs no bot token, so the webhook uses it without loading one. */
export const botInbound: Pick<ChannelConnector, 'verifyInbound' | 'receive'> = {
  verifyInbound: (headers, expectedSecret) => sameSecret(expectedSecret, headers[SECRET_HEADER]),
  receive: (raw): Update | null => {
    const update = updateSchema.safeParse(raw);
    return update.success ? update.data : null;
  },
};

export interface BotConnectorOptions {
  provider: BotProvider;
  token: string;
  baseUrl?: string | undefined;
  dispatcher?: Dispatcher | undefined;
}

export function botConnector(options: BotConnectorOptions): ChannelConnector {
  const api = botApi({
    provider: options.provider,
    token: options.token,
    ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
    ...(options.dispatcher ? { dispatcher: options.dispatcher } : {}),
  });
  const capabilities = CAPABILITIES;
  return {
    provider: options.provider,
    connect: async () => {
      await api.getMe();
    },
    health: async (): Promise<Health> => {
      try {
        await api.getMe();
        return { up: true };
      } catch (error) {
        return { up: false, detail: asSafeError(error).message };
      }
    },
    ...botInbound,
    sendText: (message) => sent(api.sendMessage(message.to, message.text)),
    sendMedia: (message) => sent(api.sendFile(message.to, message.file, message.caption)),
    listCapabilities: () => capabilities,
    // A bot token does not expire; rotating it is a new account version (T-202).
    refreshCredentials: async () => {},
    handleRateLimit: rateLimitWait,
    // Webhook delivery needs no open connection.
    disconnect: async () => {},
  };
}

/** ADR-005 §6 / AT-04: the bot is an administrator (or creator) of `channel` allowed to post. */
export async function channelPostCheck(
  options: BotConnectorOptions & { channel: string },
): Promise<{ ok: boolean; detail?: string }> {
  const api = botApi({
    provider: options.provider,
    token: options.token,
    ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
    ...(options.dispatcher ? { dispatcher: options.dispatcher } : {}),
  });
  try {
    const me = await api.getMe();
    const member = await api.getChatMember(options.channel, me.id);
    const admin = member.status === 'administrator' || member.status === 'creator';
    if (admin && member.can_post_messages !== false) return { ok: true };
    return { ok: false, detail: `bot is ${member.status} without post rights` };
  } catch (error) {
    return { ok: false, detail: asSafeError(error).message };
  }
}
