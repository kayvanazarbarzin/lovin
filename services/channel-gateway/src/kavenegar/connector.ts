// Kavenegar SMS behind the ChannelConnector contract (T-531, ADR-005 §Channel 1): text out from the
// account's line, polling in. No webhook: Kavenegar's forward-to-URL callback documents no secret or
// signature, so inbound SMS is only read from the line's inbox (kavenegar/poll.ts). No media and no
// channel posts. A conversation's chat id is the customer's number in E.164 (`+98…`).
import { createHash } from 'node:crypto';
import { normalizeIranPhone } from '@lavin/i18n';
import type { Dispatcher } from 'undici';
import {
  rateLimitWait,
  unsupported,
  type Capability,
  type ChannelConnector,
  type Health,
} from '../connector.ts';
import type { InboundMessage } from '../inbound.ts';
import {
  inboxEntrySchema,
  kavenegarApi,
  KavenegarApiError,
  type InboxEntry,
  type KavenegarApi,
} from './api.ts';

const CAPABILITIES: readonly Capability[] = ['text', 'polling'];

export interface KavenegarCredentials {
  api_key: string;
  line_number: string;
}

export interface KavenegarConnectorOptions {
  credentials: KavenegarCredentials;
  baseUrl?: string | undefined;
  dispatcher?: Dispatcher | undefined;
}

/** KavenegarApiError carries only the method and the status code, never the key-bearing URL. */
const safe = (error: unknown) =>
  error instanceof KavenegarApiError ? error : new Error('Kavenegar request failed');

/** A stable `localid` per send request (52 bits of its idempotency key), so a send retried after
 * a crash returns Kavenegar's first record instead of a second SMS (ADR-005 §Channel 4). */
export function localIdOf(clientMsgId: string): number {
  return Number.parseInt(createHash('sha256').update(clientMsgId).digest('hex').slice(0, 13), 16);
}

/** One inbox entry as a provider-neutral inbound message; the message id is unique per account. */
export function fromInboxEntry(entry: InboxEntry): InboundMessage {
  const chatId = normalizeIranPhone(entry.sender);
  return {
    chatId,
    externalId: String(entry.messageid),
    senderId: chatId,
    text: entry.message,
    attachments: [],
    date: entry.date,
  };
}

async function healthOf(api: KavenegarApi): Promise<Health> {
  try {
    await api.info();
    return { up: true };
  } catch (error) {
    return { up: false, detail: safe(error).message };
  }
}

export function kavenegarConnector(options: KavenegarConnectorOptions): ChannelConnector {
  const api = kavenegarApi({
    apiKey: options.credentials.api_key,
    baseUrl: options.baseUrl,
    dispatcher: options.dispatcher,
  });
  const line = options.credentials.line_number;
  return {
    provider: 'kavenegar',
    connect: async () => {
      await api.info();
    },
    health: () => healthOf(api),
    // No inbound HTTP path exists for this provider, so any inbound request is refused.
    verifyInbound: () => false,
    receive: (raw) => {
      const entry = inboxEntrySchema.safeParse(raw);
      return entry.success ? fromInboxEntry(entry.data) : null;
    },
    sendText: async (message) => {
      const localid = message.clientMsgId ? localIdOf(message.clientMsgId) : undefined;
      try {
        const sms = { receptor: message.to, sender: line, message: message.text, localid };
        return { providerRef: String(await api.send(sms)) };
      } catch (error) {
        throw safe(error);
      }
    },
    sendMedia: async () => unsupported('media'),
    listCapabilities: () => CAPABILITIES,
    // An API key does not expire; changing it is a new account version (T-202).
    refreshCredentials: async () => {},
    handleRateLimit: rateLimitWait,
    disconnect: async () => {},
  };
}
