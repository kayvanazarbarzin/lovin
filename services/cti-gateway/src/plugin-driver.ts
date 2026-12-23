// A plugin as a PBX driver (T-548, ADR-012 §2 adapters; docs/api/plugin-adapter.yaml). cti-gateway
// serves no inbound HTTP, so events come by long poll through the plugin's own proxy. Every
// (re)connect checks health and the declared capabilities, then hands the live channels to
// `onResync` before newer events, like the AMI driver; failures reconnect with backoff + jitter.
// Reads are signed with the connection's events secret, call control with its control secret.
// Only what the signed manifest declares is ever called: anything else is PBX_CAPABILITY_MISSING.
import { setTimeout as sleep } from 'node:timers/promises';
import { backoffDelay, type BackoffOptions } from '@lavin/events';
import {
  ADAPTER_CAPABILITIES,
  ADAPTER_ROUTES,
  callAdapter,
  type AdapterCall,
  type AdapterTarget,
} from '@lavin/http';
import {
  PbxCapabilityMissingError,
  PbxControlUnavailableError,
  type PbxDriver,
  type PbxEventHandlers,
} from './driver.ts';
import {
  agentSchema,
  capabilitiesSchema,
  eventsSchema,
  healthSchema,
  queuesSchema,
  snapshotSchema,
} from './plugin-wire.ts';

export const PLUGIN_PBX_CAPABILITIES = ADAPTER_CAPABILITIES.pbx;
export type PluginPbxCapability = (typeof PLUGIN_PBX_CAPABILITIES)[number];

/** Only names of the contract (manifest `adapters.pbx.capabilities`). */
export function declaredPbxCapabilities(declared: unknown): PluginPbxCapability[] {
  const names = Array.isArray(declared) ? declared : [];
  return PLUGIN_PBX_CAPABILITIES.filter((name) => names.includes(name));
}

export interface PluginPbxOptions {
  baseUrl: string;
  connectionId: string;
  eventsSecret: string;
  controlSecret?: string | undefined;
  declared: readonly PluginPbxCapability[];
  backoff?: BackoffOptions | undefined;
  onError: (error: unknown) => void;
}

/** The plugin holds an empty poll this long; Lavin waits a little longer. */
const POLL_WAIT = { seconds: '25', timeoutMs: 35_000 };
/** An empty answer sooner than this is held back, so a plugin that ignores `wait` cannot make
 * Lavin spin on it. */
const MIN_EMPTY_POLL_MS = 1_000;

interface Link {
  options: PluginPbxOptions;
  reads: AdapterTarget;
  stopping: AbortController;
  state: { stopped: boolean; connected: boolean; connects: number };
}

const read = (link: Link, call: AdapterCall) =>
  callAdapter(link.reads, { ...call, signal: link.stopping.signal });

/** Waits `ms`, or less when the driver stops. */
const pause = (link: Link, ms: number) =>
  ms > 0 ? sleep(ms, undefined, { signal: link.stopping.signal }).catch(() => undefined) : null;

function need(link: Link, capability: PluginPbxCapability) {
  if (!link.options.declared.includes(capability)) throw new PbxCapabilityMissingError(capability);
}

async function control(link: Link, capability: PluginPbxCapability, call: AdapterCall) {
  need(link, capability);
  if (!link.options.controlSecret) throw new PbxControlUnavailableError();
  await callAdapter({ ...link.reads, secret: link.options.controlSecret }, call);
}

/** Health, declared capabilities, then the live channels; returns the event cursor. */
async function connect(link: Link, handlers: PbxEventHandlers) {
  const health = healthSchema.parse(await read(link, { route: ADAPTER_ROUTES.health }));
  if (!health.up) throw new Error(`plugin down: ${health.detail ?? 'no detail'}`);
  const raw = await read(link, { route: ADAPTER_ROUTES.capabilities });
  const offered = capabilitiesSchema.parse(raw).pbx;
  const missing = link.options.declared.filter((name) => !offered.includes(name));
  if (missing.length > 0) throw new Error(`plugin does not offer ${missing.join(', ')}`);
  const snapshot = snapshotSchema.parse(await read(link, { route: ADAPTER_ROUTES.pbxChannels }));
  await handlers.onResync(snapshot.channels);
  return snapshot.cursor;
}

async function poll(link: Link, handlers: PbxEventHandlers, cursor: string) {
  const query = { cursor, wait: POLL_WAIT.seconds };
  const call = { route: ADAPTER_ROUTES.pbxEvents, query, timeoutMs: POLL_WAIT.timeoutMs };
  const started = Date.now();
  const page = eventsSchema.parse(await read(link, call));
  for (const event of page.events) await handlers.onEvent(event);
  if (page.events.length === 0) await pause(link, MIN_EMPTY_POLL_MS - (Date.now() - started));
  return page.cursor;
}

/** Connected session until it fails or the driver stops. */
async function session(link: Link, handlers: PbxEventHandlers, onConnected: () => void) {
  let cursor = await connect(link, handlers);
  link.state.connected = true;
  link.state.connects++;
  handlers.onState?.('connected');
  onConnected();
  while (!link.state.stopped) cursor = await poll(link, handlers, cursor);
}

async function run(link: Link, handlers: PbxEventHandlers) {
  const { state, options } = link;
  for (let attempt = 0; !state.stopped; attempt++) {
    try {
      await session(link, handlers, () => (attempt = -1));
    } catch (error) {
      if (!state.stopped) options.onError(error);
    }
    // As the AMI client: a deliberate stop reports nothing, the next worker sets the status.
    if (state.connected && !state.stopped) handlers.onState?.('disconnected');
    state.connected = false;
    if (state.stopped) break;
    await pause(link, backoffDelay(Math.max(0, attempt), options.backoff));
  }
}

function controls(link: Link): Pick<PbxDriver, 'originate' | 'transfer' | 'hangup'> {
  return {
    // The adapter contract has no call id: the dial request id stays inside the gateway (T-606).
    originate: ({ extension, number, context }) =>
      control(link, 'originate', {
        route: ADAPTER_ROUTES.pbxOriginate,
        body: { extension, number, context },
      }),
    transfer: (body) => control(link, 'transfer', { route: ADAPTER_ROUTES.pbxTransfer, body }),
    hangup: (body) => control(link, 'hangup', { route: ADAPTER_ROUTES.pbxHangup, body }),
  };
}

function queries(link: Link): Pick<PbxDriver, 'getQueueStatus' | 'getAgentState'> {
  return {
    async getQueueStatus(queue) {
      need(link, 'queue_status');
      const call = { route: ADAPTER_ROUTES.pbxQueues, query: queue ? { queue } : {} };
      return queuesSchema.parse(await read(link, call)).queues;
    },
    async getAgentState({ extension, context }) {
      need(link, 'agent_state');
      const call = { route: ADAPTER_ROUTES.pbxAgent, params: { extension }, query: { context } };
      return agentSchema.parse(await read(link, call));
    },
  };
}

export function pluginPbxDriver(options: PluginPbxOptions): PbxDriver {
  const link: Link = {
    options,
    reads: {
      baseUrl: options.baseUrl,
      account: options.connectionId,
      secret: options.eventsSecret,
    },
    stopping: new AbortController(),
    state: { stopped: false, connected: false, connects: 0 },
  };
  let loop: Promise<void> | undefined;
  return {
    subscribeEvents(handlers) {
      loop ??= run(link, handlers);
    },
    ...controls(link),
    ...queries(link),
    health: () => ({ connected: link.state.connected, connects: link.state.connects }),
    async stop() {
      link.state.stopped = true;
      link.stopping.abort();
      await loop;
    },
  };
}
