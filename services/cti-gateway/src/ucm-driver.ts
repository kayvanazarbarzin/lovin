// Grandstream UCM over its own API (T-530, ADR-005 §CTI 2). Events: the WebSocket API
// (`wss://<host>:<port>/websockify`) subscribed to ActiveCallStatus, opened with the HTTPS API
// session cookie of the events account; every (re)connect resyncs from listBridgedChannels and
// listUnBridgedChannels before newer events, and a silent socket (no heartbeat answer) reconnects.
// Call control uses short HTTPS sessions of the control account, as the AMI driver does. The UCM
// API has no queue-member penalty and its call-barge parameters are not verified on a device yet,
// so `queueMembers` and `monitor` are absent (PBX_CAPABILITY_MISSING).
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { backoffDelay, type BackoffOptions } from '@lavin/events';
import { z } from 'zod';
import {
  PbxControlUnavailableError,
  type PbxDriver,
  type PbxEventHandlers,
  type QueueStatus,
} from './driver.ts';
import { ucmOnce, ucmSession, ucmUrl, type UcmEndpoint, type UcmSession } from './ucm-api.ts';
import {
  notifyRecords,
  ucmCallEvents,
  ucmResync,
  type UcmLegs,
  type UcmLiveChannels,
} from './ucm-calls.ts';

export interface GrandstreamUcmConfig {
  events: UcmEndpoint;
  control?: UcmEndpoint | undefined;
  /** WebSocket heartbeat; three silent periods reconnect. Default 20 s. */
  heartbeatMs?: number | undefined;
  backoff?: BackoffOptions | undefined;
  onError?: ((error: unknown) => void) | undefined;
}

interface Link {
  config: GrandstreamUcmConfig;
  reads: UcmSession;
  legs: UcmLegs;
  socket: WebSocket | undefined;
  stopping: AbortController;
  state: { stopped: boolean; connected: boolean; connects: number };
}

const OPEN_TIMEOUT_MS = 10_000;
/** Node's WebSocket (undici) takes `{ headers }`; the DOM typing of WebSocket does not know it. */
type NodeWebSocket = new (url: string, init: { headers: Record<string, string> }) => WebSocket;
const SILENT = Symbol('silent');
type Next = (waitMs: number) => Promise<unknown>;

const responseSchema = z.object({
  type: z.literal('response'),
  message: z.looseObject({ action: z.string(), status: z.coerce.number() }),
});
const itemsSchema = (key: string) =>
  z.object({ [key]: z.array(z.record(z.string(), z.unknown())).nullable().default([]) });
const queueCallingSchema = z.object({
  CallQueues: z.object({ member: z.array(z.unknown()).nullable().default([]) }).optional(),
});

const textOf = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;

function parse(data: unknown): unknown {
  try {
    return typeof data === 'string' ? JSON.parse(data) : null;
  } catch {
    return null;
  }
}

function send(socket: WebSocket, action: string, fields: Record<string, unknown> = {}) {
  const message = { transactionid: randomUUID(), action, ...fields };
  socket.send(JSON.stringify({ type: 'request', message }));
}

/** Messages in arrival order; `next` gives SILENT after `waitMs` without one, and throws once the
 * socket is closed and drained. */
function inbox(socket: WebSocket): Next {
  const queue: unknown[] = [];
  let failure: Error | undefined;
  let wake = () => {};
  socket.addEventListener('message', (event) => {
    queue.push(parse(event.data));
    wake();
  });
  const fail = (reason: string) => () => {
    failure ??= new Error(reason);
    wake();
  };
  socket.addEventListener('close', fail('UCM WebSocket closed'));
  socket.addEventListener('error', fail('UCM WebSocket failed'));
  return async (waitMs) => {
    if (queue.length === 0 && !failure) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.max(0, waitMs));
        wake = () => (clearTimeout(timer), resolve());
      });
      wake = () => {};
    }
    if (queue.length > 0) return queue.shift();
    if (failure) throw failure;
    return SILENT;
  };
}

function opened(socket: WebSocket) {
  return new Promise<void>((resolve, reject) => {
    const failed = (reason: string) => () => (clearTimeout(timer), reject(new Error(reason)));
    const timer = setTimeout(failed('UCM WebSocket did not open'), OPEN_TIMEOUT_MS);
    socket.addEventListener('open', () => (clearTimeout(timer), resolve()), { once: true });
    socket.addEventListener('close', failed('UCM WebSocket refused'), { once: true });
  });
}

/** Waits for the answer to `subscribe`; a refused subscription (e.g. -9 no permission) throws. */
async function subscribed(next: Next) {
  const deadline = Date.now() + OPEN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const answer = responseSchema.safeParse(await next(deadline - Date.now()));
    if (!answer.success || answer.data.message.action !== 'subscribe') continue;
    const { status } = answer.data.message;
    if (status !== 0) throw new Error(`UCM subscribe failed: status ${status}`);
    return;
  }
  throw new Error('UCM subscribe timed out');
}

async function channelNames(reads: UcmSession, action: string, keys: string[]) {
  const names = new Set<string>();
  for (const item of itemsSchema('channel').parse(await reads.call(action)).channel ?? []) {
    for (const key of keys) {
      const name = textOf(item[key]);
      if (name) names.add(name);
    }
  }
  return names;
}

/** Channel names the UCM lists as live: bridged pairs and unbridged channels. */
async function liveChannels(reads: UcmSession): Promise<UcmLiveChannels> {
  return {
    bridged: await channelNames(reads, 'listBridgedChannels', ['channel1', 'channel2']),
    unbridged: await channelNames(reads, 'listUnBridgedChannels', ['channel']),
  };
}

async function deliver(link: Link, handlers: PbxEventHandlers, message: unknown) {
  for (const record of notifyRecords(message)) {
    for (const event of ucmCallEvents(link.legs, record)) await handlers.onEvent(event);
  }
}

/** One connected socket until it closes, stalls or the driver stops. */
async function session(link: Link, handlers: PbxEventHandlers, onConnected: () => void) {
  const { events, heartbeatMs = 20_000 } = link.config;
  const cookie = await link.reads.cookie();
  const headers = { cookie: `session-identify=${cookie}` };
  const socket = new (WebSocket as unknown as NodeWebSocket)(ucmUrl(events, 'ws'), { headers });
  link.socket = socket;
  const next = inbox(socket);
  await opened(socket);
  send(socket, 'subscribe', { eventnames: ['ActiveCallStatus'] });
  await subscribed(next);
  await handlers.onResync(ucmResync(link.legs, await liveChannels(link.reads)));
  Object.assign(link.state, { connected: true, connects: link.state.connects + 1 });
  handlers.onState?.('connected');
  onConnected();
  const heartbeat = setInterval(() => send(socket, 'heartbeat'), heartbeatMs);
  try {
    while (!link.state.stopped) {
      const message = await next(heartbeatMs * 3);
      if (message === SILENT) throw new Error('UCM WebSocket stalled');
      await deliver(link, handlers, message);
    }
  } finally {
    clearInterval(heartbeat);
  }
}

async function run(link: Link, handlers: PbxEventHandlers) {
  const { state, config } = link;
  for (let attempt = 0; !state.stopped; attempt++) {
    try {
      await session(link, handlers, () => (attempt = -1));
    } catch (error) {
      if (!state.stopped) config.onError?.(error);
    }
    link.socket?.close();
    // A refused or expired cookie must not be reused: the next session logs in again.
    await link.reads.close();
    if (state.connected && !state.stopped) handlers.onState?.('disconnected');
    state.connected = false;
    if (state.stopped) break;
    const signal = link.stopping.signal;
    await sleep(backoffDelay(Math.max(0, attempt), config.backoff), undefined, { signal }).catch(
      () => undefined,
    );
  }
}

async function control(link: Link, action: string, fields: Record<string, string>) {
  const endpoint = link.config.control;
  if (!endpoint) throw new PbxControlUnavailableError();
  await ucmOnce(endpoint, action, fields);
}

/** Extension → device state text (`Idle`, `InUse`, `Busy`, `Unavailable`, `Ringing`). */
async function extensionStates(reads: UcmSession) {
  const raw = await reads.call('listAccount', { options: 'extension,status' });
  const states = new Map<string, string>();
  for (const item of itemsSchema('account').parse(raw).account ?? []) {
    const extension = textOf(item['extension']);
    if (extension) states.set(extension, textOf(item['status']) ?? 'Unknown');
  }
  return states;
}

/** Queues by extension (the UCM's queue id); members from the static/dynamic seat list. The API
 * reports no pause state, so `paused` is false. */
async function queueStatus(reads: UcmSession, wanted?: string): Promise<QueueStatus[]> {
  const raw = await reads.call('listQueue', { options: 'extension,queue_name,members' });
  const queues = (itemsSchema('queue').parse(raw).queue ?? []).flatMap((item) => {
    const queue = textOf(item['extension']);
    return queue && (!wanted || queue === wanted)
      ? [{ queue, seats: textOf(item['members']) }]
      : [];
  });
  const states = queues.length > 0 ? await extensionStates(reads) : new Map<string, string>();
  const result: QueueStatus[] = [];
  for (const { queue, seats } of queues) {
    const calling = await reads.call('getQueueCalling', { extension: queue, role: 'answer' });
    const waiting = queueCallingSchema.parse(calling).CallQueues?.member?.length ?? 0;
    const names = (seats ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean);
    const members = names.map((name) => ({
      name,
      status: states.get(name) ?? 'Unknown',
      paused: false,
    }));
    result.push({ queue, waiting, members });
  }
  return result;
}

export function grandstreamUcmDriver(config: GrandstreamUcmConfig): PbxDriver {
  const stopping = new AbortController();
  const link: Link = {
    config,
    reads: ucmSession(config.events, stopping.signal),
    legs: new Map(),
    socket: undefined,
    stopping,
    state: { stopped: false, connected: false, connects: 0 },
  };
  let loop: Promise<void> | undefined;
  return {
    subscribeEvents(handlers) {
      if (loop) throw new Error('PBX events already subscribed');
      loop = run(link, handlers);
    },
    originate: ({ extension, number }) =>
      control(link, 'dialOutbound', { caller: extension, outbound: number }),
    transfer: ({ channel, extension }) => control(link, 'callTransfer', { channel, extension }),
    hangup: ({ channel }) => control(link, 'Hangup', { channel }),
    getQueueStatus: (queue) => queueStatus(link.reads, queue),
    async getAgentState({ extension }) {
      return { extension, status: (await extensionStates(link.reads)).get(extension) ?? 'Unknown' };
    },
    health: () => ({ connected: link.state.connected, connects: link.state.connects }),
    async stop() {
      link.state.stopped = true;
      link.stopping.abort();
      link.socket?.close();
      await loop;
    },
  };
}
