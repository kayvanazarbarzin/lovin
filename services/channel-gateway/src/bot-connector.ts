// Bale and Telegram behind the ChannelConnector contract (ADR-005 §Channel 1–2): one Bot API code
// path, base URL per provider. Telegram: text and media in/out, webhook. Bale: text and webhook;
// its media and channel posts come with T-204 and stay UNSUPPORTED_CAPABILITY until then. The bot
// token is the account's `credential_ref` secret; the webhook secret header is checked in constant
// time before the body is parsed.
import { timingSafeEqual } from 'node:crypto';
import type { Dispatcher } from 'undici';
import { botApi, BotApiError, type BotProvider } from './bot-api.ts';
import {
  rateLimitWait,
  unsupported,
  type Capability,
  type ChannelConnector,
  type Health,
} from './connector.ts';
import { updateSchema, type Update } from './inbound.ts';

export const SECRET_HEADER = 'x-telegram-bot-api-secret-token';
const CAPABILITIES: Record<BotProvider, readonly Capability[]> = {
  bale: ['text', 'webhook'],
  telegram: ['text', 'media', 'webhook'],
};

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
  const capabilities = CAPABILITIES[options.provider];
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
    sendMedia: async (message) => {
      if (!capabilities.includes('media')) unsupported('media');
      return sent(api.sendFile(message.to, message.file, message.caption));
    },
    listCapabilities: () => capabilities,
    // A bot token does not expire; rotating it is a new account version (T-202).
    refreshCredentials: async () => {},
    handleRateLimit: rateLimitWait,
    // Webhook delivery needs no open connection.
    disconnect: async () => {},
  };
}
