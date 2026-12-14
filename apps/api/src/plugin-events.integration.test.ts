// @integration — T-546 plugin events on the real permission matrix, with cases opened by support's
// own code. A subscribed plugin gets an in-scope event exactly once although it is replayed, signed
// with the tenant's event key for that plugin only; a case of another team or without a team, an
// event whose permission the plugin lacks, a disabled or unsubscribed plugin get nothing; a
// delivery whose record left the plugin's scope, or whose plugin was disabled, after intake is
// dropped unsent; a failing plugin is retried with backoff, its other deliveries wait with it, and
// the last attempt leaves a dead letter; a worker that lost its lease never overwrites the row; a
// signing fault on Lavin's side does not count as an attempt.
import { PLUGIN_EVENTS } from '@lavin/contracts';
import { verifyEventSignature } from '@lavin/http';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  deliverPluginEvent,
  PLUGIN_EVENT_MAX_ATTEMPTS,
  pluginClientId,
} from './modules/plugins/index.ts';
import {
  crmEvent,
  deliveries,
  drain,
  intake,
  openedCase,
  startEventHarness,
  type EventHarness,
} from './test-support/plugin-events.ts';

disableRyukOnWindows();
const MIRROR = 'acme.case-mirror';
const FLAKY = 'acme.flaky';
const VIEW = ['support.case.view'];
let h: EventHarness;

beforeAll(async () => {
  h = await startEventHarness([FLAKY]);
  await h.install(MIRROR, {
    events: ['case.created.v1', 'lead.created.v1'],
    permissions: VIEW,
    on: true,
  });
  await h.install('acme.off', { events: ['case.created.v1'], permissions: VIEW, on: false });
  await h.install('acme.deaf', { events: ['case.closed.v1'], permissions: VIEW, on: true });
}, 600_000);

afterAll(() => h?.stop(), 120_000);

const plugins = () => h.received.splice(0).map((request) => request.plugin);

async function secondsUntilDue(eventId: string) {
  const { rows } = await h.pool.query<{ wait: number }>(
    `SELECT extract(epoch FROM next_attempt_at - now())::float AS wait
       FROM evnt.plugin_delivery WHERE event_id = $1`,
    [eventId],
  );
  return rows[0]?.wait ?? 0;
}

describe('plugin events (T-546)', () => {
  it('delivers a subscribed, in-scope event once, signed for that plugin, despite a replay', async () => {
    const event = await openedCase(h, h.teams.own);
    expect(PLUGIN_EVENTS['case.created.v1'].schema.safeParse(event).success).toBe(true);
    expect(await intake(h, event)).toBe(true);
    expect(await intake(h, event)).toBe(false);
    await drain(h);
    await drain(h);
    expect(h.received.map((request) => request.plugin)).toEqual([MIRROR]);
    const [request] = h.received.splice(0);
    const { keys } = await h.keys.jwks(h.tenant);
    expect(keys).toHaveLength(2);
    const signed = { keys, headers: request?.headers ?? {}, body: request?.body ?? '' };
    const audience = (id: string) => pluginClientId(id, h.tenant);
    expect(await verifyEventSignature({ ...signed, audience: audience(MIRROR) })).toBe(true);
    expect(await verifyEventSignature({ ...signed, audience: audience('acme.deaf') })).toBe(false);
    expect(request?.headers['x-lavin-event-id']).toBe(event.event_id);
    const body = JSON.parse(signed.body) as Record<string, unknown>;
    expect(body).toMatchObject({ event_id: event.event_id, event_type: 'case.created.v1' });
    expect(body).not.toHaveProperty('actor');
    expect(await deliveries(h, event.event_id)).toEqual([
      { plugin_id: MIRROR, status: 'delivered', attempts: 1, last_status: 204 },
    ]);
  });

  it('sends nothing for another team, no team, or an event the plugin may not see', async () => {
    const other = await openedCase(h, h.teams.other);
    const teamless = await openedCase(h, null);
    expect(PLUGIN_EVENTS['case.created.v1'].schema.safeParse(teamless).success).toBe(true);
    const lead = crmEvent(h, {
      type: 'lead.created.v1',
      aggregate: 'lead',
      payload: {
        lead_id: h.teams.own,
        crm_ref: '42',
        source: 'form',
        team_id: h.teams.own,
        owner_id: null,
      },
    });
    for (const event of [other, teamless, lead]) await intake(h, event);
    await drain(h);
    expect(plugins()).toEqual([]);
    for (const event of [other, teamless, lead])
      expect(await deliveries(h, event.event_id)).toEqual([]);
  });

  it("drops a delivery unsent when the record left the plugin's scope after intake", async () => {
    const event = await openedCase(h, h.teams.own);
    await intake(h, event);
    await h.pool.query('UPDATE care.ticket SET team_id = $2 WHERE id = $1', [
      event.aggregate_id,
      h.teams.other,
    ]);
    await drain(h);
    expect(plugins()).toEqual([]);
    expect(await deliveries(h, event.event_id)).toEqual([
      { plugin_id: MIRROR, status: 'dropped', attempts: 1, last_status: null },
    ]);
  });

  it('drops a delivery unsent when the plugin was disabled after intake', async () => {
    const event = await openedCase(h, h.teams.own);
    await intake(h, event);
    await h.pool.query(
      'UPDATE conf.plugin_tenant SET enabled = false, role_id = NULL WHERE tenant_id = $1 AND plugin_id = $2',
      [h.tenant, MIRROR],
    );
    await drain(h);
    expect(plugins()).toEqual([]);
    expect(await deliveries(h, event.event_id)).toEqual([
      { plugin_id: MIRROR, status: 'dropped', attempts: 1, last_status: null },
    ]);
  });

  it('retries a failing plugin with backoff, pausing its queue, then keeps a dead letter', async () => {
    await h.install(FLAKY, { events: ['case.created.v1'], permissions: VIEW, on: true });
    const first = await openedCase(h, h.teams.own);
    const second = await openedCase(h, h.teams.own);
    await intake(h, first);
    await intake(h, second);
    await drain(h);
    expect(plugins()).toEqual([FLAKY]);
    expect(await deliveries(h, first.event_id)).toEqual([
      { plugin_id: FLAKY, status: 'pending', attempts: 1, last_status: 500 },
    ]);
    expect(await deliveries(h, second.event_id)).toEqual([
      { plugin_id: FLAKY, status: 'pending', attempts: 0, last_status: null },
    ]);
    expect(await secondsUntilDue(first.event_id)).toBeGreaterThan(4);
    expect(await secondsUntilDue(second.event_id)).toBeGreaterThan(4);
    await h.pool.query(
      'UPDATE evnt.plugin_delivery SET attempts = $2, next_attempt_at = now() WHERE event_id = $1',
      [first.event_id, PLUGIN_EVENT_MAX_ATTEMPTS - 1],
    );
    await drain(h);
    expect(plugins()).toEqual([FLAKY]);
    expect(await deliveries(h, first.event_id)).toEqual([
      { plugin_id: FLAKY, status: 'dead', attempts: PLUGIN_EVENT_MAX_ATTEMPTS, last_status: 500 },
    ]);
  });

  it('never overwrites a row another worker took over after the lease ran out', async () => {
    const event = await openedCase(h, h.teams.own);
    await intake(h, event);
    const takenOver = {
      ...h.deps,
      async eventKey(tenantId: string) {
        await h.pool.query(
          'UPDATE evnt.plugin_delivery SET attempts = attempts + 1 WHERE event_id = $1',
          [event.event_id],
        );
        return h.deps.eventKey(tenantId);
      },
    };
    expect(await deliverPluginEvent(takenOver)).toBe(true);
    expect(plugins()).toEqual([FLAKY]);
    expect(await deliveries(h, event.event_id)).toEqual([
      { plugin_id: FLAKY, status: 'pending', attempts: 2, last_status: null },
    ]);
  });

  it('does not count an attempt when Lavin cannot sign', async () => {
    const event = await openedCase(h, h.teams.own);
    await intake(h, event);
    const broken = { ...h.deps, eventKey: () => Promise.reject(new Error('no key')) };
    await expect(deliverPluginEvent(broken)).rejects.toThrow('no key');
    expect(await deliveries(h, event.event_id)).toEqual([
      { plugin_id: FLAKY, status: 'pending', attempts: 0, last_status: null },
    ]);
    expect(plugins()).toEqual([]);
  });
});
