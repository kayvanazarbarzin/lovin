// An admin-defined SMS panel behind the ChannelConnector contract (T-531): text out from the
// account's line through the definition's `send` request, health through its `health` request,
// inbound by the panel's webhook (sms-http/webhook.ts) or by polling (sms-http/poll.ts). No media,
// no channel posts. A conversation's chat id is the customer's number in E.164 (`+98…`).
import { createHash, randomUUID } from 'node:crypto';
import { normalizeIranPhone } from '@lavin/i18n';
import type { SmsHttpDefinition } from '@lavin/settings';
import {
  rateLimitWait,
  unsupported,
  type Capability,
  type ChannelConnector,
  type Health,
} from '../connector.ts';
import type { InboundMessage } from '../inbound.ts';
import { panelRequest, SmsPanelError, type PanelCallOptions } from './request.ts';
import { recipientFor, textAt, type Values } from './template.ts';

export interface SmsHttpConnectorOptions extends PanelCallOptions {
  definition: SmsHttpDefinition;
}

export interface SmsFields {
  from: string;
  text: string;
  id: string | null;
  to: string | null;
  /** Unix seconds the panel gives (or the arrival time). */
  date: number;
}

/** One received SMS as a provider-neutral message; null when the sender is not a number. Without a
 * panel message id the id is a hash of sender, line, text and `sameWithin` (a time bucket). */
export function smsMessage(fields: SmsFields, sameWithin: number): InboundMessage | null {
  const chatId = normalizeIranPhone(fields.from);
  if (!/^\+?\d{3,20}$/.test(chatId) || !fields.text) return null;
  const hash = createHash('sha256')
    .update([chatId, fields.to ?? '', fields.text, String(sameWithin)].join('\n'))
    .digest('hex');
  return {
    chatId,
    externalId: fields.id ? `id:${fields.id}` : `h:${hash.slice(0, 40)}`,
    senderId: chatId,
    text: fields.text.slice(0, 4096),
    attachments: [],
    date: fields.date,
  };
}

/** Secrets and the line, the values every request of a definition may use. */
export function baseValues(definition: SmsHttpDefinition): Values {
  const secrets = Object.entries(definition.secrets).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  );
  return { ...Object.fromEntries(secrets), line: definition.line };
}

async function healthOf(definition: SmsHttpDefinition, options: PanelCallOptions): Promise<Health> {
  try {
    await panelRequest(
      'health',
      { request: definition.health, values: baseValues(definition) },
      options,
    );
    return { up: true };
  } catch (error) {
    return { up: false, detail: error instanceof SmsPanelError ? error.message : 'health failed' };
  }
}

export function smsHttpConnector(options: SmsHttpConnectorOptions): ChannelConnector {
  const { definition } = options;
  const call: PanelCallOptions = {
    internalHosts: options.internalHosts,
    timeoutMs: options.timeoutMs,
  };
  const capabilities: readonly Capability[] = ['text', definition.inbound.mode];
  return {
    provider: 'sms_http',
    connect: async () => {
      await panelRequest(
        'health',
        { request: definition.health, values: baseValues(definition) },
        call,
      );
    },
    health: () => healthOf(definition, call),
    // Webhooks are matched by their secret path alias (sms-http/webhook.ts), never by this hook.
    verifyInbound: () => false,
    receive: () => null,
    sendText: async (message) => {
      const values = {
        ...baseValues(definition),
        to: recipientFor(message.to, definition.recipient_format),
        text: message.text,
        ref: message.clientMsgId ?? randomUUID(),
      };
      const answer = await panelRequest('send', { request: definition.send, values }, call);
      const id = textAt(answer, definition.send.message_id);
      if (!id || id === '0') throw new SmsPanelError('send failed: no message id');
      return { providerRef: id };
    },
    sendMedia: async () => unsupported('media'),
    listCapabilities: () => capabilities,
    // Secrets do not expire; changing them is a new account version (T-202).
    refreshCredentials: async () => {},
    handleRateLimit: rateLimitWait,
    disconnect: async () => {},
  };
}
