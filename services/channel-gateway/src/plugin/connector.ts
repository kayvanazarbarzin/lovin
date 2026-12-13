// A plugin as a channel driver (T-548, ADR-012 §2 adapters) behind the same ChannelConnector as the
// built-in ones: the gateway calls the plugin's adapter routes (docs/api/plugin-adapter.yaml)
// through the plugin's own proxy, signed with the account's credential secret. Its capabilities are
// what the signed manifest declares, never what the plugin answers at run time; `connect` only
// checks that the plugin really offers them, and every health check runs it after `/health`, so a
// plugin that drops a declared capability reads as down. Inbound messages arrive on the channel webhook
// (plugin/webhook.ts), which checks the signature on the raw body, so the header-only
// `verifyInbound` of the contract always refuses.
import { randomUUID } from 'node:crypto';
import {
  ADAPTER_CAPABILITIES,
  ADAPTER_ROUTES,
  AdapterError,
  callAdapter,
  type AdapterTarget,
} from '@lavin/http';
import { z } from 'zod';
import {
  rateLimitWait,
  type Capability,
  type ChannelConnector,
  type Health,
  type OutboundMedia,
  type OutboundText,
} from '../connector.ts';

/** What the adapter contract can carry for a channel (manifest `adapters.channel.capabilities`). */
export const PLUGIN_CHANNEL_CAPABILITIES = ADAPTER_CAPABILITIES.channel;
/** Recipients, chats, messages and senders as the plugin names them. */
export const PLUGIN_ID_TEXT = /^[A-Za-z0-9_@.+-]{1,200}$/;

const healthSchema = z.object({ up: z.boolean(), detail: z.string().max(500).optional() });
const capabilitiesSchema = z.object({ channel: z.array(z.string()).max(20).default([]) });
const sentSchema = z.object({ provider_ref: z.string().min(1).max(200) });

export const inboundSchema = z.strictObject({
  messages: z
    .array(
      z.strictObject({
        chat_id: z.string().regex(PLUGIN_ID_TEXT),
        message_id: z.string().regex(PLUGIN_ID_TEXT),
        sender_id: z.string().regex(PLUGIN_ID_TEXT).nullable().default(null),
        text: z.string().max(4096).nullable().default(null),
        date: z.int().positive(),
      }),
    )
    .min(1)
    .max(100),
});
export type PluginInbound = z.infer<typeof inboundSchema>;

/** Only names of the contract, so a manifest cannot smuggle in e.g. `channel_post`. */
export function declaredChannelCapabilities(declared: unknown): Capability[] {
  const names = Array.isArray(declared) ? declared : [];
  return PLUGIN_CHANNEL_CAPABILITIES.filter((name) => names.includes(name));
}

/** The plugin does not offer a capability its manifest declares; the message names it. */
class CapabilityGap extends Error {}

/** Adapter errors carry route and status only; anything else becomes a fixed text. */
function safeError(error: unknown): Error {
  if (error instanceof AdapterError || error instanceof CapabilityGap) return error;
  if (error instanceof z.ZodError) return new Error('plugin answer does not match the contract');
  return new Error('plugin call failed');
}

async function sent(call: Promise<unknown>) {
  try {
    return { providerRef: sentSchema.parse(await call).provider_ref };
  } catch (error) {
    throw safeError(error);
  }
}

/** The inbound half needs no secret of Lavin's, so the webhook uses it without loading one. */
export function pluginInbound(declared: readonly Capability[]) {
  return {
    listCapabilities: () => declared,
    receive: (raw: unknown): PluginInbound | null => {
      const parsed = inboundSchema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    },
  } satisfies Pick<ChannelConnector, 'listCapabilities' | 'receive'>;
}

export interface PluginConnectorOptions {
  target: AdapterTarget;
  declared: readonly Capability[];
}

/** Checks that the plugin really offers every declared capability. */
async function connect(options: PluginConnectorOptions) {
  const raw = await callAdapter(options.target, { route: ADAPTER_ROUTES.capabilities });
  const offered = capabilitiesSchema.parse(raw).channel;
  const missing = options.declared.filter((name) => !offered.includes(name));
  if (missing.length > 0) throw new CapabilityGap(`plugin does not offer ${missing.join(', ')}`);
}

async function health(options: PluginConnectorOptions): Promise<Health> {
  try {
    const route = ADAPTER_ROUTES.health;
    const answer = healthSchema.parse(await callAdapter(options.target, { route }));
    if (!answer.up) return { up: false, detail: answer.detail ?? 'plugin down' };
    await connect(options);
    return { up: true };
  } catch (error) {
    return { up: false, detail: safeError(error).message };
  }
}

function senders(target: AdapterTarget): Pick<ChannelConnector, 'sendText' | 'sendMedia'> {
  const send = (body: object) =>
    sent(callAdapter(target, { route: ADAPTER_ROUTES.channelSend, body }));
  const common = (message: OutboundText | OutboundMedia) => ({
    client_msg_id: message.clientMsgId ?? randomUUID(),
    to: message.to,
  });
  return {
    sendText: (message) => send({ ...common(message), text: message.text }),
    sendMedia: (message) =>
      send({
        ...common(message),
        text: message.caption || message.file.name,
        file: {
          name: message.file.name,
          content_type: message.file.contentType,
          data_base64: message.file.content.toString('base64'),
        },
      }),
  };
}

export function pluginConnector(options: PluginConnectorOptions): ChannelConnector {
  return {
    provider: 'plugin',
    connect: () => connect(options),
    health: () => health(options),
    ...pluginInbound(options.declared),
    verifyInbound: () => false,
    ...senders(options.target),
    // The shared secret is rotated by a new account version, as for a bot token.
    refreshCredentials: async () => {},
    handleRateLimit: rateLimitWait,
    disconnect: async () => {},
  };
}
