// One persistent AMI connection per PBX (ADR-005 §CTI 1): login, Ping heartbeat, reconnect with
// exponential backoff + full jitter. Events are delivered in order; after every (re)connect
// `onConnect` runs first so the caller can resynchronize state the PBX did not replay.
import { randomUUID } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import { connect as connectTls } from 'node:tls';
import { setTimeout as sleep } from 'node:timers/promises';
import { backoffDelay, type BackoffOptions } from '@lavin/events';
import { formatAction, parseMessages, type AmiMessage } from './ami-protocol.ts';

export interface AmiEndpoint {
  host: string;
  port: number;
  tls?: boolean;
  username: string;
  secret: string;
}

export interface AmiOptions extends AmiEndpoint {
  heartbeatMs?: number;
  backoff?: BackoffOptions;
  onEvent: (event: AmiMessage) => Promise<void>;
  onConnect: (client: AmiSession) => Promise<void>;
  onState?: (state: 'connected' | 'disconnected') => void;
  /** Connection and processing failures (no secrets in them); the client recovers by itself. */
  onError?: (error: unknown) => void;
}

export interface AmiSession {
  /** Sends an action and collects its response plus, for list actions, events until `EventList: Complete`. */
  request(fields: AmiMessage, timeoutMs?: number): Promise<AmiMessage[]>;
}

interface Pending {
  messages: AmiMessage[];
  resolve: (messages: AmiMessage[]) => void;
  reject: (error: Error) => void;
}

/** A response (or the last event of a list action) settles its request; other events go on. */
function route(
  message: AmiMessage,
  pending: Map<string, Pending>,
  onEvent: (event: AmiMessage) => void,
) {
  const id = message['ActionID'];
  const waiting = id ? pending.get(id) : undefined;
  if (!id || !waiting) {
    if (message['Event']) onEvent(message);
    return;
  }
  waiting.messages.push(message);
  if (message['Response'] === 'Error') {
    pending.delete(id);
    waiting.reject(new Error(message['Message'] ?? 'AMI error'));
  } else if (
    message['EventList'] === 'Complete' ||
    (message['Response'] && message['EventList'] !== 'start')
  ) {
    pending.delete(id);
    waiting.resolve(waiting.messages);
  }
}

/** Wires one socket: parses frames, routes responses to requests and events to the queue. */
function session(socket: Socket, onEvent: (event: AmiMessage) => void) {
  const pending = new Map<string, Pending>();
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    const parsed = parseMessages(buffer + chunk);
    buffer = parsed.rest;
    for (const message of parsed.messages) route(message, pending, onEvent);
  });
  socket.on('close', () => {
    for (const waiting of pending.values()) waiting.reject(new Error('AMI connection closed'));
    pending.clear();
  });
  const request = (fields: AmiMessage, timeoutMs = 5_000) =>
    new Promise<AmiMessage[]>((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => socket.destroy(new Error('AMI request timed out')), timeoutMs);
      const settle =
        <T>(fn: (value: T) => void) =>
        (value: T) => {
          clearTimeout(timer);
          fn(value);
        };
      pending.set(id, { messages: [], resolve: settle(resolve), reject: settle(reject) });
      socket.write(formatAction({ ...fields, ActionID: id }));
    });
  return { request };
}

function open(endpoint: AmiEndpoint): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const target = { host: endpoint.host, port: endpoint.port };
    const socket = endpoint.tls
      ? connectTls({ ...target, servername: endpoint.host })
      : connect(target);
    socket.setNoDelay(true);
    socket.setTimeout(10_000, () => socket.destroy(new Error('AMI connect timed out')));
    socket.once(endpoint.tls ? 'secureConnect' : 'connect', () => {
      socket.setTimeout(0);
      resolve(socket);
    });
    socket.once('error', reject);
  });
}

/** Runs one connection until it drops; resolves when the socket closes. */
async function runOnce(
  options: AmiOptions,
  stopped: () => boolean,
  keep: (socket: Socket, client?: AmiSession) => void,
) {
  const socket = await open(options);
  keep(socket);
  let queue = Promise.resolve();
  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  socket.on('error', () => undefined);
  const client = session(socket, (event) => {
    // A failed write drops the connection; the reconnect resync repairs the state.
    queue = queue
      .then(() => options.onEvent(event))
      .catch((error: unknown) => {
        options.onError?.(error);
        socket.destroy();
      });
  });
  await client.request({ Action: 'Login', Username: options.username, Secret: options.secret });
  keep(socket, client);
  // Resync runs in the event queue: events that arrive meanwhile are applied after it.
  queue = queue.then(() => options.onConnect(client));
  await queue;
  options.onState?.('connected');
  const heartbeat = setInterval(() => {
    client.request({ Action: 'Ping' }, options.heartbeatMs ?? 15_000).catch(() => socket.destroy());
  }, options.heartbeatMs ?? 15_000);
  await closed;
  clearInterval(heartbeat);
  await queue;
  if (!stopped()) options.onState?.('disconnected');
}

interface Link {
  stopped: boolean;
  connects: number;
  current?: Socket | undefined;
  session?: AmiSession | undefined;
}

/** Reconnects with backoff until stopped; a clean session end resets the attempt counter. */
async function reconnectLoop(options: AmiOptions, link: Link) {
  const counted: AmiOptions = {
    ...options,
    onState: (state) => {
      if (state === 'connected') link.connects++;
      options.onState?.(state);
    },
  };
  const keep = (socket: Socket, client?: AmiSession) => {
    link.current = socket;
    link.session = client;
  };
  for (let attempt = 0; !link.stopped; attempt++) {
    try {
      await runOnce(counted, () => link.stopped, keep);
      attempt = -1;
    } catch (error) {
      options.onError?.(error);
      link.current?.destroy();
    }
    link.session = undefined;
    if (!link.stopped) await sleep(backoffDelay(Math.max(0, attempt), options.backoff));
  }
}

/** Keeps the connection up until `stop()`; `connects()` counts successful logins + resyncs. */
export function startAmi(options: AmiOptions) {
  const link: Link = { stopped: false, connects: 0 };
  const loop = reconnectLoop(options, link);
  const live = () => (link.current?.destroyed ? undefined : link.session);
  return {
    connects: () => link.connects,
    connected: () => live() !== undefined,
    /** An action on the live session (read-only account: status queries only). */
    request(fields: AmiMessage, timeoutMs?: number) {
      const session = live();
      return session
        ? session.request(fields, timeoutMs)
        : Promise.reject(new Error('AMI not connected'));
    },
    async stop() {
      link.stopped = true;
      link.current?.destroy();
      await loop;
    },
  };
}

/** One action on a short-lived session (login, action, logoff): for the control account. */
export async function amiOnce(endpoint: AmiEndpoint, fields: AmiMessage, timeoutMs = 10_000) {
  const socket = await open(endpoint);
  socket.on('error', () => undefined);
  try {
    const client = session(socket, () => undefined);
    await client.request({ Action: 'Login', Username: endpoint.username, Secret: endpoint.secret });
    const reply = await client.request(fields, timeoutMs);
    await client.request({ Action: 'Logoff' }).catch(() => undefined);
    return reply;
  } finally {
    socket.destroy();
  }
}
