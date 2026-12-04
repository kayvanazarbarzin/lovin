// Bale behind the ChannelConnector contract (ADR-005 §Channel 1–2). Implemented today: text out and
// webhook in. Media, keyboards and channel posts come with T-204; until then they are
// UNSUPPORTED_CAPABILITY. The bot token is the account's `credential_ref` secret.
import { timingSafeEqual } from 'node:crypto';
import { baleApi, BaleError } from './bale.ts';
import {
  rateLimitWait,
  unsupported,
  type Capability,
  type ChannelConnector,
  type Health,
} from './connector.ts';
import { updateSchema, type Update } from './inbound.ts';

export const SECRET_HEADER = 'x-telegram-bot-api-secret-token';
const BALE_CAPABILITIES: readonly Capability[] = ['text', 'webhook'];

function sameSecret(expected: string, given: string | string[] | undefined): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** BaleError carries only the method and Bale's description, never the token-bearing URL. */
function reason(error: unknown): string {
  return error instanceof BaleError ? error.message : 'Bale request failed';
}

/** The inbound half of the contract needs no bot token, so the webhook uses it without loading one. */
export const baleInbound: Pick<ChannelConnector, 'verifyInbound' | 'receive'> = {
  verifyInbound: (headers, expectedSecret) => sameSecret(expectedSecret, headers[SECRET_HEADER]),
  receive: (raw): Update | null => {
    const update = updateSchema.safeParse(raw);
    return update.success ? update.data : null;
  },
};

export function baleConnector(options: { token: string; baseUrl?: string }): ChannelConnector {
  const api = baleApi({
    token: options.token,
    ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
  });
  return {
    provider: 'bale',
    connect: async () => {
      await api.getMe();
    },
    health: async (): Promise<Health> => {
      try {
        await api.getMe();
        return { up: true };
      } catch (error) {
        return { up: false, detail: reason(error) };
      }
    },
    ...baleInbound,
    sendText: async (message) => {
      try {
        const sent = await api.sendMessage(message.to, message.text);
        return { providerRef: String(sent.message_id) };
      } catch (error) {
        throw error instanceof BaleError ? error : new Error(reason(error));
      }
    },
    sendMedia: () => unsupported('media'),
    listCapabilities: () => BALE_CAPABILITIES,
    // A bot token does not expire; rotating it is a new account version (T-202).
    refreshCredentials: async () => {},
    handleRateLimit: rateLimitWait,
    // Webhook delivery needs no open connection.
    disconnect: async () => {},
  };
}
