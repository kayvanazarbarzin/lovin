// One persistent AMI connection per PBX (ADR-005 §CTI 1): login, Ping heartbeat, reconnect with
// exponential backoff + full jitter. Events are delivered in order; after every (re)connect
// `onConnect` runs first so the caller can resynchronize state the PBX did not replay.
import { randomUUID } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { backoffDelay, type BackoffOptions } from '@lavin/events';
import { formatAction, parseMessages, type AmiMessage } from './ami-protocol.ts';

export interface AmiOptions {
  host: string;
  port: number;
  username: string;
  secret: string;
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

function open(options: AmiOptions): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: options.host, port: options.port });
    socket.setNoDelay(true);
    socket.setTimeout(10_000, () => socket.destroy(new Error('AMI connect timed out')));
    socket.once('connect', () => {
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
  keep: (socket: Socket) => void,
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

/** Keeps the connection up until `stop()`; `connects()` counts successful logins + resyncs. */
export function startAmi(options: AmiOptions) {
  let stopped = false;
  let current: Socket | undefined;
  let connects = 0;
  const counted: AmiOptions = {
    ...options,
    onState: (state) => {
      if (state === 'connected') connects++;
      options.onState?.(state);
    },
  };
  const loop = (async () => {
    for (let attempt = 0; !stopped; attempt++) {
      try {
        await runOnce(
          counted,
          () => stopped,
          (socket) => (current = socket),
        );
        attempt = -1;
      } catch (error) {
        options.onError?.(error);
        current?.destroy();
      }
      if (!stopped) await sleep(backoffDelay(Math.max(0, attempt), options.backoff));
    }
  })();
  return {
    connects: () => connects,
    /** Test hook: drops the TCP connection as a network failure would. */
    drop: () => current?.destroy(),
    async stop() {
      stopped = true;
      current?.destroy();
      await loop;
    },
  };
}
