'use client';
// One notification stream per browser (T-570): every tab subscribes (the header bell on each page,
// the list on `/notifications`), but only the tab holding the Web Lock opens the BFF relay; it
// passes each notification to the other tabs over a BroadcastChannel. When that tab closes, the
// lock moves to another tab, whose new stream replays the last second, so a subscriber may see a
// notification twice. Browsers have few connections per site over HTTP/1.1, and a board or inbox
// tab already holds a stream of its own. Without Web Locks or BroadcastChannel each tab streams.
import type { Notification } from './model.ts';

type Listener = (item: Notification) => void;

const NAME = 'lavin-notifications';
const listeners = new Set<Listener>();
let stopFeed: (() => void) | null = null;

function deliver(item: Notification) {
  for (const listener of listeners) listener(item);
}

function openStream(onItem: Listener) {
  const source = new EventSource('/notifications/stream');
  source.addEventListener('notification', (event: MessageEvent<string>) => {
    try {
      onItem(JSON.parse(event.data) as Notification);
    } catch {
      // A malformed line carries no notification.
    }
  });
  return () => source.close();
}

function startFeed(): () => void {
  if (!('locks' in navigator) || typeof BroadcastChannel === 'undefined')
    return openStream(deliver);
  const channel = new BroadcastChannel(NAME);
  channel.onmessage = (event: MessageEvent<Notification>) => deliver(event.data);
  const waiting = new AbortController();
  let release = () => {};
  const lead = () =>
    new Promise<void>((resolve) => {
      const close = openStream((item) => {
        deliver(item);
        channel.postMessage(item);
      });
      release = () => {
        close();
        resolve();
      };
    });
  // Rejects with AbortError when the tab stops waiting for the lock.
  navigator.locks.request(NAME, { signal: waiting.signal }, lead).catch(() => undefined);
  return () => {
    waiting.abort();
    release();
    channel.close();
  };
}

/** Calls `listener` with each new in-app notification of the caller; returns the unsubscribe. */
export function subscribeNotifications(listener: Listener) {
  listeners.add(listener);
  stopFeed ??= startFeed();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    stopFeed?.();
    stopFeed = null;
  };
}
