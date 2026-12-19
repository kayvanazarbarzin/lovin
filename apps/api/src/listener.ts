// One Postgres connection per pool carries the LISTEN of every server-sent event stream (T-570): a
// stream used to hold a connection of its own, so a live bell in every tab could exhaust the pool.
// A channel is listened on at its first subscriber and unlistened after its last; the connection is
// closed once no channel is left. A lost connection is replaced after a second, listened again, and
// every subscriber woken without a payload: the streams read by cursor, so a wake only makes them
// look, and a NOTIFY sent while the connection was down is not missed.
import type { Pool, PoolClient } from 'pg';

/** Gets the NOTIFY payload, or `undefined` after a reconnect (anything may have been missed). */
export type Wake = (payload: string | undefined) => void;

interface Hub {
  pool: Pool;
  channels: Map<string, Set<Wake>>;
  client: PoolClient | null;
  /** Connect, LISTEN, UNLISTEN and close run one after another, in call order. */
  queue: Promise<void>;
  retrying: boolean;
}

const RECONNECT_MS = 1_000;
const CHANNEL_NAME = /^[a-z_][a-z0-9_]*$/u;
const hubs = new WeakMap<Pool, Hub>();

function hubOf(pool: Pool) {
  let hub = hubs.get(pool);
  if (!hub) {
    hub = { pool, channels: new Map(), client: null, queue: Promise.resolve(), retrying: false };
    hubs.set(pool, hub);
  }
  return hub;
}

function run<T>(hub: Hub, step: () => Promise<T>): Promise<T> {
  const result = hub.queue.then(step);
  hub.queue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function lost(hub: Hub, client: PoolClient) {
  if (hub.client !== client) return;
  hub.client = null;
  client.release(true);
  if (hub.channels.size > 0) retry(hub);
}

function retry(hub: Hub) {
  if (hub.retrying) return;
  hub.retrying = true;
  setTimeout(() => {
    hub.retrying = false;
    run(hub, async () => {
      if (!hub.client && hub.channels.size > 0) await open(hub);
    }).catch(() => retry(hub));
  }, RECONNECT_MS).unref();
}

/** Connects, listens on every channel in use and wakes their subscribers. */
async function open(hub: Hub) {
  const client = await hub.pool.connect();
  hub.client = client;
  client.on('notification', (message) => {
    for (const wake of hub.channels.get(message.channel) ?? []) wake(message.payload);
  });
  client.on('error', () => lost(hub, client));
  try {
    for (const channel of hub.channels.keys()) await client.query(`LISTEN ${channel}`);
  } catch (error) {
    lost(hub, client);
    throw error;
  }
  for (const wakes of hub.channels.values()) for (const wake of wakes) wake(undefined);
  return client;
}

async function unlisten(hub: Hub, channel: string, wake: Wake) {
  const wakes = hub.channels.get(channel);
  if (!wakes?.delete(wake) || wakes.size > 0) return;
  hub.channels.delete(channel);
  const client = hub.client;
  if (!client) return;
  if (hub.channels.size > 0) return void (await client.query(`UNLISTEN ${channel}`));
  hub.client = null;
  client.release(true);
}

/** Subscribes `wake` to a NOTIFY channel; resolves once it listens, to the unsubscribe function. */
export async function listen(pool: Pool, channel: string, wake: Wake): Promise<() => void> {
  if (!CHANNEL_NAME.test(channel)) throw new Error(`invalid channel name: ${channel}`);
  const hub = hubOf(pool);
  await run(hub, async () => {
    const client = hub.client ?? (await open(hub));
    let wakes = hub.channels.get(channel);
    if (!wakes) {
      await client.query(`LISTEN ${channel}`);
      wakes = new Set();
      hub.channels.set(channel, wakes);
    }
    wakes.add(wake);
  });
  return () => void run(hub, () => unlisten(hub, channel, wake)).catch(() => undefined);
}
