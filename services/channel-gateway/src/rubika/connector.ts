// Rubika behind the ChannelConnector contract (ADR-005 §Channel 1–2): text out, webhook or polling in.
// No media and no channel posts: Rubika has no documented admin check for a bot in a channel, so
// `channel_post` is not offered and channel posts end as `manual_handoff` (§6, AT-04).
import type { Dispatcher } from 'undici';
import {
  rateLimitWait,
  unsupported,
  type Capability,
  type ChannelConnector,
} from '../connector.ts';
import { rubikaApi, RubikaApiError } from './api.ts';
import { parseWebhookBody } from './inbound.ts';

const CAPABILITIES: readonly Capability[] = ['text', 'webhook', 'polling'];

export interface RubikaConnectorOptions {
  token: string;
  baseUrl?: string | undefined;
  dispatcher?: Dispatcher | undefined;
}

/** RubikaApiError carries only the method and the API status, never the token URL. */
const safe = (error: unknown) =>
  error instanceof RubikaApiError ? error : new Error('Rubika request failed');

export function rubikaConnector(options: RubikaConnectorOptions): ChannelConnector {
  const api = rubikaApi(options);
  return {
    provider: 'rubika',
    connect: async () => {
      await api.getMe();
    },
    health: async () => {
      try {
        await api.getMe();
        return { up: true };
      } catch (error) {
        return { up: false, detail: safe(error).message };
      }
    },
    // The secret is the random path alias, matched when the account is looked up; Rubika sends no
    // secret header and documents no signature, so there is nothing else to compare here.
    verifyInbound: () => true,
    receive: parseWebhookBody,
    sendText: async (message) => {
      try {
        const sent = await api.sendMessage(message.to, message.text);
        return { providerRef: String(sent.message_id) };
      } catch (error) {
        throw safe(error);
      }
    },
    sendMedia: async () => unsupported('media'),
    listCapabilities: () => CAPABILITIES,
    // A bot token does not expire; rotating it is a new account version (T-202).
    refreshCredentials: async () => {},
    handleRateLimit: rateLimitWait,
    disconnect: async () => {},
  };
}
