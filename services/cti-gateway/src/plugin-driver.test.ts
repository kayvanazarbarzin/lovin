// T-548: a stub plugin behind the PBX adapter contract. Events after a resync, in order and mapped
// to the gateway's CallEvent; only declared capabilities are called, control with its own secret;
// failures and malformed answers reconnect and resync; stop ends a long poll at once.
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { verifySignature } from '@lavin/http';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CallEvent, ChannelSnapshot } from './calls.ts';
import { PbxCapabilityMissingError, PbxControlUnavailableError, type PbxDriver } from './driver.ts';
import { pluginPbxDriver, type PluginPbxCapability } from './plugin-driver.ts';

const EVENTS_SECRET = 'events-secret';
const CONTROL_SECRET = 'control-secret';
/** New per test: a late request of an earlier test's driver is not counted. */
let CONNECTION = randomUUID();
const AT = '2026-12-14T08:30:00.000Z';
const wireChannel = {
  uniqueid: '1.1',
  linkedid: '1.1',
  channel: 'PJSIP/trunk-0001',
  caller_number: '+989121234567',
  exten: '200',
  context: 'from-trunk',
  up: false,
  at: AT,
};

interface Seen {
  path: string;
  signedBy: 'events' | 'control' | 'none';
  body: string;
}
const plugin = {
  healthUp: true,
  offered: [] as string[],
  pages: [] as unknown[],
  holdMs: 30,
  seen: [] as Seen[],
};

function signer(request: IncomingMessage, body: string): Seen['signedBy'] {
  const signed = { method: request.method ?? '', path: request.url ?? '', body };
  if (verifySignature(EVENTS_SECRET, request.headers, signed)) return 'events';
  if (verifySignature(CONTROL_SECRET, request.headers, signed)) return 'control';
  return 'none';
}

function route(path: string): unknown {
  if (path.endsWith('/health'))
    return plugin.healthUp ? { up: true } : { up: false, detail: 'trunk' };
  if (path.endsWith('/capabilities')) return { pbx: plugin.offered };
  if (path.endsWith('/pbx/channels')) return { cursor: 'c0', channels: [wireChannel] };
  if (path.includes('/pbx/queues'))
    return {
      queues: [
        {
          queue: 'sales',
          waiting: 2,
          members: [{ name: 'PJSIP/101', status: 'Idle', paused: false }],
        },
      ],
    };
  return {};
}

let server: Server;
let baseUrl = '';
beforeAll(async () => {
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      const path = request.url ?? '';
      if (path.includes(CONNECTION))
        plugin.seen.push({ path, signedBy: signer(request, body), body });
      const send = (json: unknown) =>
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(json));
      if (!path.includes('/pbx/events')) return send(route(path));
      const cursor = new URL(path, 'http://x').searchParams.get('cursor');
      const page = plugin.pages.shift();
      if (page) return send(page);
      setTimeout(() => send({ cursor, events: [] }), plugin.holdMs).unref();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const drivers: PbxDriver[] = [];
afterEach(async () => {
  await Promise.all(drivers.splice(0).map((driver) => driver.stop()));
  CONNECTION = randomUUID();
  Object.assign(plugin, { healthUp: true, offered: [], pages: [], holdMs: 30, seen: [] });
});

function start(declared: PluginPbxCapability[], control = true) {
  const errors: unknown[] = [];
  const driver = pluginPbxDriver({
    baseUrl,
    connectionId: CONNECTION,
    eventsSecret: EVENTS_SECRET,
    controlSecret: control ? CONTROL_SECRET : undefined,
    declared,
    backoff: { baseMs: 10, capMs: 20 },
    onError: (error) => errors.push(error),
  });
  drivers.push(driver);
  const got = {
    events: [] as CallEvent[],
    resyncs: [] as ChannelSnapshot[][],
    states: [] as string[],
  };
  return { driver, errors, got };
}

function subscribe(started: ReturnType<typeof start>) {
  started.driver.subscribeEvents({
    onEvent: async (event) => void started.got.events.push(event),
    onResync: async (live) => void started.got.resyncs.push(live),
    onState: (state) => started.got.states.push(state),
  });
}

describe('plugin PBX driver (T-548)', () => {
  it('resyncs, then delivers mapped events in order with the cursor', async () => {
    plugin.pages.push({
      cursor: 'c1',
      events: [
        { kind: 'channel', channel: { ...wireChannel, up: true } },
        { kind: 'dial_end', uniqueid: '1.2', linkedid: '1.1', disposition: 'answered', at: AT },
        { kind: 'call_end', linkedid: '1.1', at: AT },
      ],
    });
    const started = start([]);
    subscribe(started);
    await vi.waitFor(() => expect(started.got.events).toHaveLength(3));
    const snapshot = { uniqueid: '1.1', linkedid: '1.1', channel: 'PJSIP/trunk-0001' };
    expect(started.got.resyncs).toEqual([
      [
        {
          ...snapshot,
          callerNumber: '+989121234567',
          exten: '200',
          context: 'from-trunk',
          up: false,
          at: new Date(AT),
        },
      ],
    ]);
    expect(started.got.events.map((event) => event.kind)).toEqual([
      'channel',
      'dialEnd',
      'callEnd',
    ]);
    expect(started.got.events[1]).toEqual({
      kind: 'dialEnd',
      uniqueid: '1.2',
      linkedid: '1.1',
      disposition: 'answered',
      at: new Date(AT),
    });
    await vi.waitFor(() =>
      expect(plugin.seen.some((seen) => seen.path.includes('cursor=c1&wait=25'))).toBe(true),
    );
    const base = `/adapter/v1/${CONNECTION}`;
    expect(plugin.seen.slice(0, 4).map((seen) => seen.path)).toEqual([
      `${base}/health`,
      `${base}/capabilities`,
      `${base}/pbx/channels`,
      `${base}/pbx/events?cursor=c0&wait=25`,
    ]);
    expect(plugin.seen.every((seen) => seen.signedBy === 'events')).toBe(true);
    expect(started.driver.health()).toEqual({ connected: true, connects: 1 });
    expect(started.got.states).toEqual(['connected']);
  });

  it('calls only declared capabilities, and call control with the control secret', async () => {
    plugin.offered = ['originate', 'queue_status'];
    const { driver } = start(['originate', 'queue_status']);
    const originate = { extension: '101', number: '+989121234567', context: 'lavin-dial' };
    await expect(
      driver.transfer({ channel: 'x', extension: '102', context: 'c' }),
    ).rejects.toBeInstanceOf(PbxCapabilityMissingError);
    await expect(driver.getAgentState({ extension: '101', context: 'c' })).rejects.toBeInstanceOf(
      PbxCapabilityMissingError,
    );
    expect(plugin.seen).toEqual([]);
    await driver.originate(originate);
    expect(plugin.seen).toEqual([
      {
        path: `/adapter/v1/${CONNECTION}/pbx/originate`,
        signedBy: 'control',
        body: JSON.stringify(originate),
      },
    ]);
    expect(await driver.getQueueStatus('sales')).toEqual([
      {
        queue: 'sales',
        waiting: 2,
        members: [{ name: 'PJSIP/101', status: 'Idle', paused: false }],
      },
    ]);
    expect(plugin.seen.at(-1)).toMatchObject({
      path: `/adapter/v1/${CONNECTION}/pbx/queues?queue=sales`,
      signedBy: 'events',
    });
    const readOnly = start(['originate'], false).driver;
    await expect(readOnly.originate(originate)).rejects.toBeInstanceOf(PbxControlUnavailableError);
  });

  it('reconnects and resyncs after a malformed answer', async () => {
    plugin.pages.push({ cursor: 'c1', events: [{ kind: 'unknown', linkedid: '1.1' }] });
    const started = start([]);
    subscribe(started);
    await vi.waitFor(() => expect(started.got.resyncs).toHaveLength(2));
    expect(started.errors).toHaveLength(1);
    expect(started.got.events).toEqual([]);
    await vi.waitFor(() =>
      expect(started.driver.health()).toEqual({ connected: true, connects: 2 }),
    );
    expect(started.got.states).toEqual(['connected', 'disconnected', 'connected']);
  });

  it('stays disconnected while the plugin is down or lacks a declared capability', async () => {
    const lacking = start(['hangup']);
    subscribe(lacking);
    await vi.waitFor(() => expect(lacking.errors.length).toBeGreaterThan(0));
    expect((lacking.errors[0] as Error).message).toBe('plugin does not offer hangup');
    plugin.healthUp = false;
    const down = start([]);
    subscribe(down);
    await vi.waitFor(() => expect(down.errors.length).toBeGreaterThan(0));
    expect((down.errors[0] as Error).message).toBe('plugin down: trunk');
    expect(plugin.seen.some((seen) => seen.path.endsWith('/pbx/channels'))).toBe(false);
    expect([lacking.driver.health(), down.driver.health()]).toEqual([
      { connected: false, connects: 0 },
      { connected: false, connects: 0 },
    ]);
  });

  it('holds back empty answers that come too soon, so it never spins on a plugin', async () => {
    plugin.holdMs = 0;
    const started = start([]);
    subscribe(started);
    await vi.waitFor(() => expect(started.driver.health().connected).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const polls = plugin.seen.filter((seen) => seen.path.includes('/pbx/events')).length;
    expect(polls).toBeGreaterThan(0);
    expect(polls).toBeLessThanOrEqual(3);
  });

  it('ends a long poll at once when stopped', async () => {
    plugin.holdMs = 20_000;
    const started = start([]);
    subscribe(started);
    await vi.waitFor(() =>
      expect(plugin.seen.some((seen) => seen.path.includes('/pbx/events'))).toBe(true),
    );
    const begun = Date.now();
    await started.driver.stop();
    expect(Date.now() - begun).toBeLessThan(1_000);
    expect(started.errors).toEqual([]);
  });
});
