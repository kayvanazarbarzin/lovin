// T-530: the Grandstream UCM driver against a stand-in built from the UCM HTTPS and WebSocket API
// guides (the T-213 driver contract): ActiveCallStatus → call events in the guide's order, resync of
// the live legs after a reconnect, call control only on the control account, reads on the events
// account, and the capabilities the UCM lacks absent (the runtime answers PBX_CAPABILITY_MISSING).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallEvent, ChannelSnapshot } from './calls.ts';
import { PbxControlUnavailableError, type PbxDriver } from './driver.ts';
import { notifyRecords, ucmCallEvents, type UcmLegs } from './ucm-calls.ts';
import { grandstreamUcmDriver, type GrandstreamUcmConfig } from './ucm-driver.ts';
import { startUcmStandIn, type UcmStandIn } from '@lavin/test-kit';

const EVENTS = { username: 'lavinevents', secret: 'Events-secret-1' };
const CONTROL = { username: 'lavincontrol', secret: 'Control-secret-1' };
const TRUNK = 'PJSIP/trunk_1-00000001';
const AGENT = 'PJSIP/101-00000002';

type Fields = Record<string, unknown>;
const unbridge = (action: string, fields: Fields) => ({ action, chantype: 'unbridge', ...fields });
const caller = (action: string, state: string) =>
  unbridge(action, {
    channel: TRUNK,
    uniqueid: '1700.1',
    linkedid: '1700.1',
    state,
    callernum: '09121234567',
    connectednum: 's',
    inbound_trunk_name: 'Mokhaberat',
  });
const agent = (action: string, state: string) =>
  unbridge(action, { channel: AGENT, uniqueid: '1700.2', linkedid: '1700.1', state });
const bridgeAdd = {
  action: 'add',
  chantype: 'bridge',
  channel1: TRUNK,
  channel2: AGENT,
  uniqueid1: '1700.1',
  uniqueid2: '1700.2',
};
const push = (eventbody: Fields[]) => ({
  type: 'request',
  message: [{ action: 'notify', eventname: 'ActiveCallStatus', eventbody }],
});
function idOf(event: CallEvent) {
  if (event.kind === 'channel') return event.channel.uniqueid;
  return 'uniqueid' in event ? event.uniqueid : event.linkedid;
}
const names = (events: CallEvent[]) => events.map((event) => `${event.kind}:${idOf(event)}`);

function apply(legs: UcmLegs, records: Fields[]) {
  return notifyRecords(push(records)).flatMap((record) => ucmCallEvents(legs, record));
}

describe('UCM ActiveCallStatus → call events', () => {
  it('maps the guide sequence of an answered inbound call, bridge records first', () => {
    const legs: UcmLegs = new Map();
    const started = apply(legs, [caller('add', 'Ring'), agent('add', 'Down')]);
    expect(names(started)).toEqual(['channel:1700.1', 'channel:1700.2', 'dial:1700.2']);
    const first = started[0] as Extract<CallEvent, { kind: 'channel' }>;
    expect(first.channel).toMatchObject({ callerNumber: '+989121234567', context: 'from-trunk' });
    expect(started[2]).toMatchObject({ kind: 'dial', extension: '101' });
    expect(apply(legs, [caller('update', 'Ring'), agent('update', 'Ringing')])).toEqual([]);
    const up = apply(legs, [caller('update', 'Up'), agent('update', 'Up')]);
    expect(names(up)).toEqual(['answered:1700.1', 'dialEnd:1700.2', 'answered:1700.2']);
    // Joining the bridge deletes the unbridged records: not a hangup, even listed first.
    const deletes = [
      unbridge('delete', { channel: TRUNK }),
      unbridge('delete', { channel: AGENT }),
    ];
    expect(names(apply(legs, [...deletes, bridgeAdd]))).toEqual([
      'bridged:1700.1',
      'bridged:1700.2',
    ]);
    const leave = { action: 'delete', chantype: 'bridge', channel: TRUNK, channel2: AGENT };
    const readded = [caller('add', 'Ring'), agent('add', 'Ring')].map((record) => ({
      ...record,
      linkedid: '',
    }));
    expect(apply(legs, [leave, ...readded])).toEqual([]);
    const ended = apply(legs, deletes.reverse());
    expect(names(ended)).toEqual(['hangup:1700.2', 'hangup:1700.1', 'callEnd:1700.1']);
  });

  it('a dialed leg that goes before answering is missed; other pushes are ignored', () => {
    const legs: UcmLegs = new Map();
    apply(legs, [caller('add', 'Ring'), agent('add', 'Down'), agent('update', 'Ringing')]);
    const missed = apply(legs, [unbridge('delete', { channel: AGENT })]);
    expect(missed[0]).toMatchObject({ kind: 'dialEnd', disposition: 'missed' });
    expect(names(missed)).toEqual(['dialEnd:1700.2', 'hangup:1700.2']);
    expect(notifyRecords({ type: 'response', message: { action: 'heartbeat' } })).toEqual([]);
    expect(notifyRecords({ type: 'request', message: [{ action: 'notify' }] })).toEqual([]);
    expect(apply(legs, [unbridge('add', { channel: 'PJSIP/102-0003', linkedid: '' })])).toEqual([]);
  });
});

let stand: UcmStandIn;
const drivers: PbxDriver[] = [];
const endpoint = (account: { username: string; secret: string }) => ({
  host: '127.0.0.1',
  port: stand.port(),
  tls: false,
  ...account,
});

function start(overrides: Partial<GrandstreamUcmConfig> = {}) {
  const seen = {
    events: [] as CallEvent[],
    resyncs: [] as ChannelSnapshot[][],
    states: [] as string[],
    errors: [] as string[],
  };
  const driver = grandstreamUcmDriver({
    events: endpoint(EVENTS),
    control: endpoint(CONTROL),
    backoff: { baseMs: 20, capMs: 50 },
    onError: (error) => seen.errors.push(error instanceof Error ? error.message : String(error)),
    ...overrides,
  });
  drivers.push(driver);
  driver.subscribeEvents({
    onEvent: async (event) => void seen.events.push(event),
    onResync: async (live) => void seen.resyncs.push(live),
    onState: (state) => seen.states.push(state),
  });
  return { driver, seen };
}

beforeEach(async () => {
  stand = await startUcmStandIn({
    [EVENTS.username]: EVENTS.secret,
    [CONTROL.username]: CONTROL.secret,
  });
});

afterEach(async () => {
  await Promise.all(drivers.splice(0).map((driver) => driver.stop()));
  await stand.close();
});

describe('Grandstream UCM driver (T-530)', () => {
  it('resyncs, then delivers pushed channel changes in order on the events account', async () => {
    const { driver, seen } = start();
    await vi.waitFor(() => expect(seen.states).toEqual(['connected']));
    expect(seen.resyncs).toEqual([[]]);
    const logins = stand.requests.filter((request) => request.action === 'login');
    expect(logins.map((request) => request.user)).toEqual([EVENTS.username]);
    stand.push([caller('add', 'Ring'), agent('add', 'Down')]);
    stand.push([caller('update', 'Up'), agent('update', 'Up')]);
    await vi.waitFor(() => expect(seen.events).toHaveLength(6));
    expect(names(seen.events)).toEqual([
      'channel:1700.1',
      'channel:1700.2',
      'dial:1700.2',
      'answered:1700.1',
      'dialEnd:1700.2',
      'answered:1700.2',
    ]);
    expect(driver.health()).toEqual({ connected: true, connects: 1 });
  });

  it('after a cut it logs in again and resyncs the legs the UCM still lists', async () => {
    const { driver, seen } = start();
    await vi.waitFor(() => expect(stand.subscribers()).toBe(1));
    stand.push([caller('add', 'Ring'), agent('add', 'Down')]);
    stand.push([
      unbridge('add', { channel: 'PJSIP/102-0003', uniqueid: '1800.1', linkedid: '1800.1' }),
    ]);
    await vi.waitFor(() => expect(seen.events).toHaveLength(4));
    stand.bridged.push({ ...bridgeAdd });
    stand.drop();
    await vi.waitFor(() => expect(seen.resyncs).toHaveLength(2));
    expect(seen.resyncs[1]?.map((channel) => channel.uniqueid)).toEqual(['1700.1', '1700.2']);
    expect(seen.states).toEqual(['connected', 'disconnected', 'connected']);
    expect(new Set(stand.socketCookies).size).toBe(2);
    expect(driver.health().connects).toBe(2);
  });

  it('call control uses short sessions of the control account; the UCM lacks two capabilities', async () => {
    const { driver } = start();
    await driver.originate({ extension: '101', number: '09121234567', context: 'from-internal' });
    await driver.transfer({ channel: AGENT, extension: '102', context: 'from-internal' });
    await driver.hangup({ channel: TRUNK });
    const control = stand.requests.filter((request) => request.user === CONTROL.username);
    expect(control.map((request) => request.action)).toEqual([
      ...['challenge', 'login', 'dialOutbound', 'logout'],
      ...['challenge', 'login', 'callTransfer', 'logout'],
      ...['challenge', 'login', 'Hangup', 'logout'],
    ]);
    expect(control[2]?.fields).toMatchObject({ caller: '101', outbound: '09121234567' });
    expect(control[6]?.fields).toMatchObject({ channel: AGENT, extension: '102' });
    stand.answers['Hangup'] = { status: -16 };
    await expect(driver.hangup({ channel: TRUNK })).rejects.toThrow(
      'UCM Hangup failed: status -16',
    );
    expect(driver.queueMembers).toBeUndefined();
    expect(driver.monitor).toBeUndefined();
    const readOnly = start({ control: undefined }).driver;
    const call = { extension: '101', number: '09121234567', context: 'from-internal' };
    await expect(readOnly.originate(call)).rejects.toBeInstanceOf(PbxControlUnavailableError);
  });

  it('reads queues and extension states on the events account', async () => {
    const { driver } = start();
    stand.queues.push({ extension: '6500', queue_name: 'Support', members: '101,102' });
    stand.queues.push({ extension: '6501', queue_name: 'Sales', members: null });
    stand.queueCalling['6500'] = 2;
    stand.accounts.push(
      { extension: '101', status: 'InUse' },
      { extension: '102', status: 'Idle' },
    );
    expect(await driver.getQueueStatus()).toEqual([
      {
        queue: '6500',
        waiting: 2,
        members: [
          { name: '101', status: 'InUse', paused: false },
          { name: '102', status: 'Idle', paused: false },
        ],
      },
      { queue: '6501', waiting: 0, members: [] },
    ]);
    expect((await driver.getQueueStatus('6501')).map((queue) => queue.queue)).toEqual(['6501']);
    const context = 'from-internal';
    expect(await driver.getAgentState({ extension: '102', context })).toEqual({
      extension: '102',
      status: 'Idle',
    });
    expect((await driver.getAgentState({ extension: '999', context })).status).toBe('Unknown');
    const users = stand.requests.map((request) => request.user);
    expect(users.filter((user) => user === CONTROL.username)).toEqual([]);
  });

  it('a wrong password or a refused subscription stays disconnected, without the secret', async () => {
    const wrong = start({ events: { ...endpoint(EVENTS), secret: 'not-the-secret' } });
    await vi.waitFor(() => expect(wrong.seen.errors.length).toBeGreaterThan(1));
    expect(wrong.seen.errors[0]).toBe('UCM login failed: status -37');
    expect(wrong.seen.states).toEqual([]);
    await wrong.driver.stop();
    stand.subscribeStatus = -9;
    const refused = start();
    await vi.waitFor(() =>
      expect(refused.seen.errors).toContain('UCM subscribe failed: status -9'),
    );
    expect(refused.seen.states).toEqual([]);
    const errors = [...wrong.seen.errors, ...refused.seen.errors].join(' ');
    expect(errors).not.toContain(EVENTS.secret);
    expect(errors).not.toContain('not-the-secret');
  });

  it('a silent socket reconnects; stop ends at once and logs out', async () => {
    stand.answerHeartbeat = false;
    const { driver, seen } = start({ heartbeatMs: 40 });
    await vi.waitFor(() => expect(driver.health().connects).toBeGreaterThanOrEqual(2));
    expect(seen.errors).toContain('UCM WebSocket stalled');
    const started = Date.now();
    await driver.stop();
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(stand.requests.at(-1)?.action).toBe('logout');
  });
});
