// T-570: one notification stream per browser. Each "tab" is a fresh instance of the feed module;
// tabs share a fake Web Lock manager and Node's real BroadcastChannel; EventSource is a fake.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Notification } from './model.ts';

type Message = { data: string };

class FakeEventSource {
  static open: FakeEventSource[] = [];
  private handlers: ((message: Message) => void)[] = [];
  constructor() {
    FakeEventSource.open.push(this);
  }
  addEventListener(type: string, handler: (message: Message) => void) {
    if (type === 'notification') this.handlers.push(handler);
  }
  emit(item: Partial<Notification>) {
    for (const handler of this.handlers) handler({ data: JSON.stringify(item) });
  }
  close() {
    FakeEventSource.open = FakeEventSource.open.filter((source) => source !== this);
  }
}

/** Exclusive locks by name, granted in request order; an aborted waiter rejects. */
function fakeLocks() {
  let held = false;
  const waiting: (() => void)[] = [];
  const grant = (run: () => Promise<void>) => {
    held = true;
    void run().finally(() => {
      held = false;
      waiting.shift()?.();
    });
  };
  return {
    request(_name: string, options: { signal: AbortSignal }, run: () => Promise<void>) {
      return new Promise<void>((resolve, reject) => {
        const start = () => grant(() => run().then(resolve));
        if (!held) return start();
        waiting.push(start);
        options.signal.addEventListener('abort', () => {
          const index = waiting.indexOf(start);
          if (index < 0) return; // already granted: aborting no longer matters
          waiting.splice(index, 1);
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    },
  };
}

async function openTab() {
  vi.resetModules();
  const feed = await import('./notification-feed.ts');
  const received: string[] = [];
  const stop = feed.subscribeNotifications((item) => received.push(item.id));
  return { received, stop };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  FakeEventSource.open = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => vi.unstubAllGlobals());

describe('notification feed (T-570)', () => {
  it('opens one stream for all tabs and hands each notification to every tab', async () => {
    vi.stubGlobal('navigator', { locks: fakeLocks() });
    const first = await openTab();
    const second = await openTab();
    await settle();
    expect(FakeEventSource.open).toHaveLength(1);
    FakeEventSource.open[0]?.emit({ id: 'n1' });
    await settle();
    expect(first.received).toEqual(['n1']);
    expect(second.received).toEqual(['n1']);
    first.stop();
    second.stop();
  });

  it('moves the stream to another tab when the holding tab closes', async () => {
    vi.stubGlobal('navigator', { locks: fakeLocks() });
    const first = await openTab();
    const second = await openTab();
    await settle();
    first.stop();
    await settle();
    expect(FakeEventSource.open).toHaveLength(1);
    FakeEventSource.open[0]?.emit({ id: 'n2' });
    await settle();
    expect(second.received).toEqual(['n2']);
    expect(first.received).toEqual([]);
    second.stop();
    expect(FakeEventSource.open).toHaveLength(0);
  });

  it('streams in each tab without Web Locks', async () => {
    vi.stubGlobal('navigator', {});
    const first = await openTab();
    const second = await openTab();
    expect(FakeEventSource.open).toHaveLength(2);
    first.stop();
    second.stop();
    expect(FakeEventSource.open).toHaveLength(0);
  });
});
