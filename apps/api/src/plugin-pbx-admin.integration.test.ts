// @integration — T-551 against a stub plugin: an admin creates a PBX connection driven by a plugin,
// tests it in the API through the plugin's signed `/health` and `/capabilities` (events secret) and
// gets the version active with the verified capabilities stored. An unknown plugin, one switched off
// for the tenant and one without a PBX adapter get 422; a body of the other driver gets 422. An
// unreachable plugin or a capability gap fails the test and the version stays pending while the
// active one keeps running. Allow / deny / cross-team per changed route; no secret anywhere.
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  leakTexts,
  newSecret,
  startPluginAdmin,
  type PluginAdmin,
} from './test-support/plugin-admin.ts';

disableRyukOnWindows();
let harness: PluginAdmin;
const EVENTS = newSecret();
const CONTROL = newSecret();
const NEXT_EVENTS = newSecret();

beforeAll(async () => {
  harness = await startPluginAdmin();
}, 300_000);
afterAll(async () => harness?.close());

interface Connection {
  id: string;
  driver: string;
  plugin_id: string | null;
  host: string;
  port: number;
  status: string;
  version: number;
  pending_version: number | null;
  has_control_account: boolean;
  capabilities?: string[];
}

let names = 0;
const create = (who = harness.people.admin, extra: object = {}) =>
  harness.call(who, {
    method: 'POST',
    url: '/cti/connections',
    payload: {
      driver: 'plugin',
      plugin_id: 'acme.pbx',
      name: `ابری ${++names}`,
      business_unit_id: harness.ids.unitA,
      events_secret: EVENTS,
      control_secret: CONTROL,
      inbound_contexts: ['from-trunk'],
      ...extra,
    },
  });
const test = (id: string, who = harness.people.admin) =>
  harness.call(who, { method: 'POST', url: `/cti/connections/${id}/test` });
const update = (id: string, payload: object, who = harness.people.admin) =>
  harness.call(who, { method: 'PUT', url: `/cti/connections/${id}`, payload });
const versions = async (id: string) =>
  (
    await harness.pool.query<{ state: string; tested: boolean; capabilities: unknown }>(
      `SELECT state, tested_at IS NOT NULL AS tested, test_result->'capabilities' AS capabilities
         FROM call.pbx_connection_version WHERE connection_id = $1 ORDER BY version`,
      [id],
    )
  ).rows;

describe('plugin PBX connections (T-551)', () => {
  it('lists the plugins with a PBX adapter enabled for the tenant', async () => {
    const list = await harness.call(harness.people.admin, { url: '/cti/plugin-drivers' });
    expect(list.json<{ id: string }[]>().map((item) => item.id)).toEqual(['acme.dark', 'acme.pbx']);
    const pbx = list.json<{ id: string; capabilities: string[] }[]>()[1];
    expect(pbx?.capabilities).toEqual(['originate', 'hangup', 'queue_status']);
    const stranger = await harness.call(harness.people.stranger, { url: '/cti/plugin-drivers' });
    expect(stranger.json<{ id: string }[]>().map((item) => item.id)).toEqual(['acme.pbx']);
    expect(
      (await harness.call(harness.people.unitAdmin, { url: '/cti/plugin-drivers' })).statusCode,
    ).toBe(200);
    expect(
      (await harness.call(harness.people.viewer, { url: '/cti/plugin-drivers' })).statusCode,
    ).toBe(403);
  });

  it('create → test in the API → active with capabilities; a failed new version stays pending', async () => {
    harness.stub.secrets.add(EVENTS);
    harness.stub.offered.pbx = ['originate', 'transfer', 'hangup', 'queue_status'];
    const created = await create();
    expect(created.statusCode).toBe(201);
    const connection = created.json<Connection>();
    expect(connection).toMatchObject({
      driver: 'plugin',
      plugin_id: 'acme.pbx',
      host: 'plugin-acme--pbx-proxy',
      port: 3130,
      status: 'disabled',
      version: 0,
      pending_version: 1,
      has_control_account: false,
      capabilities: [],
    });
    const tested = await test(connection.id);
    expect(tested.statusCode).toBe(200);
    expect(tested.json()).toMatchObject({ ok: true, state: 'active', mode: 'api', version: 1 });
    const active = tested.json<{ connection: Connection }>().connection;
    expect(active).toMatchObject({ version: 1, pending_version: null, has_control_account: true });
    expect(active.capabilities).toEqual(['originate', 'hangup', 'queue_status']);
    expect(await versions(connection.id)).toEqual([
      { state: 'active', tested: true, capabilities: ['originate', 'hangup', 'queue_status'] },
    ]);

    harness.stub.secrets.add(NEXT_EVENTS);
    harness.stub.offered.pbx = ['originate', 'hangup'];
    const next = await update(connection.id, { driver: 'plugin', events_secret: NEXT_EVENTS });
    expect(next.json()).toMatchObject({ version: 1, pending_version: 2 });
    expect((await test(connection.id)).json()).toMatchObject({
      ok: false,
      state: 'pending',
      checks: [{ ok: true }, { name: 'plugin.capabilities', detail: 'missing:queue_status' }],
      connection: {
        version: 1,
        pending_version: 2,
        capabilities: ['originate', 'hangup', 'queue_status'],
      },
    });
    expect((await versions(connection.id)).map((row) => row.state)).toEqual(['active', 'pending']);
    // Settings the update left out keep the active configuration's.
    const kept = await harness.pool.query(
      `SELECT inbound_contexts, outbound_context FROM call.pbx_connection_version
        WHERE connection_id = $1 AND version = 2`,
      [connection.id],
    );
    expect(kept.rows).toEqual([
      { inbound_contexts: ['from-trunk'], outbound_context: 'from-internal' },
    ]);
  });

  it('refusals: unknown, switched off, no PBX adapter, the other driver’s body', async () => {
    const code = async (pluginId: string) =>
      (await create(harness.people.admin, { plugin_id: pluginId })).json<{ code: string }>().code;
    expect(await code('acme.none')).toBe('PLUGIN_NOT_FOUND');
    expect(await code('acme.off')).toBe('PLUGIN_NOT_ENABLED');
    expect(await code('acme.crm')).toBe('PLUGIN_ADAPTER_MISSING');
    expect(await code('acme.sms')).toBe('PLUGIN_ADAPTER_MISSING');
    const plugin = (await create()).json<Connection>();
    const ami = { host: 'pbx.example', port: 5038, events_account: { username: 'u', secret: 's' } };
    expect((await update(plugin.id, ami)).json()).toMatchObject({ code: 'DRIVER_MISMATCH' });
    const amiConnection = await harness.call(harness.people.admin, {
      method: 'POST',
      url: '/cti/connections',
      payload: { name: 'AMI', ...ami },
    });
    expect(amiConnection.statusCode).toBe(201);
    const id = amiConnection.json<Connection>().id;
    const mismatch = await update(id, { driver: 'plugin', events_secret: newSecret() });
    expect(mismatch.json()).toMatchObject({ code: 'DRIVER_MISMATCH' });
    // A plugin body with AMI fields never falls back to an AMI connection.
    const mixed = await create(harness.people.admin, ami);
    expect(mixed.statusCode).toBe(400);
  });

  it('an unreachable plugin fails the test; the version stays pending', async () => {
    const dark = (
      await create(harness.people.admin, { plugin_id: 'acme.dark' })
    ).json<Connection>();
    expect((await test(dark.id)).json()).toMatchObject({
      ok: false,
      checks: [{ name: 'plugin.health', ok: false, detail: 'unreachable' }],
      connection: { version: 0, pending_version: 1, status: 'disabled' },
    });
    expect((await versions(dark.id)).map((row) => row.state)).toEqual(['pending']);
  });

  it('deny and cross-team: viewer 403, unit-B admin 403 on create and 404 on unit A rows', async () => {
    const { viewer, unitAdmin, stranger } = harness.people;
    const connection = (await create()).json<Connection>();
    expect((await create(viewer)).statusCode).toBe(403);
    expect((await create(unitAdmin)).statusCode).toBe(403);
    const body = { driver: 'plugin', name: 'x' };
    expect((await update(connection.id, body, viewer)).statusCode).toBe(403);
    expect((await test(connection.id, viewer)).statusCode).toBe(403);
    for (const who of [unitAdmin, stranger]) {
      expect((await update(connection.id, body, who)).statusCode).toBe(404);
      expect((await test(connection.id, who)).statusCode).toBe(404);
      const list = await harness.call(who, { url: '/cti/connections' });
      expect(list.json<Connection[]>().map((item) => item.id)).not.toContain(connection.id);
    }
  });

  it('no secret in any response, log line, audit row or outbox event', async () => {
    const texts = await leakTexts(harness);
    for (const secret of [EVENTS, CONTROL, NEXT_EVENTS]) expect(texts).not.toContain(secret);
  });
});
