// @integration — T-530: an admin creates a Grandstream UCM PBX connection (driver `grandstream_ucm`:
// the AMI body, with UCM API users as accounts). With the tenant's test mode `api` the API logs in
// to the UCM stand-in with each account and the version turns active; a wrong password fails the
// test and keeps the active version. A body naming another driver gets 422 DRIVER_MISMATCH; an
// edit without a driver keeps the UCM. The accounts appear in no response, log, audit row or event.
import { CONNECTION_TEST_MODE_KEY } from '@lavin/settings';
import { disableRyukOnWindows, startUcmStandIn, type UcmStandIn } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  leakTexts,
  newSecret,
  startPluginAdmin,
  type PluginAdmin,
} from './test-support/plugin-admin.ts';

disableRyukOnWindows();
let harness: PluginAdmin;
let stand: UcmStandIn;
const EVENTS = { username: 'lavinevents', secret: newSecret() };
const CONTROL = { username: 'lavincontrol', secret: newSecret() };

beforeAll(async () => {
  harness = await startPluginAdmin();
  stand = await startUcmStandIn({
    [EVENTS.username]: EVENTS.secret,
    [CONTROL.username]: CONTROL.secret,
  });
  await harness.pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ($1, $2, 'prod', '"api"', 1, 'active', $3)`,
    [CONNECTION_TEST_MODE_KEY, harness.ids.tenant, harness.people.admin.id],
  );
}, 300_000);
afterAll(async () => {
  await stand?.close();
  await harness?.close();
});

const address = () => ({ host: '127.0.0.1', port: stand.port(), tls: false });
const admin = () => harness.people.admin;
const test = (id: string) =>
  harness.call(admin(), { method: 'POST', url: `/cti/connections/${id}/test` });
const update = (id: string, payload: object) =>
  harness.call(admin(), { method: 'PUT', url: `/cti/connections/${id}`, payload });

describe('Grandstream UCM connections (T-530)', () => {
  it('an admin creates a UCM connection and the API test logs in with both accounts', async () => {
    const created = await harness.call(admin(), {
      method: 'POST',
      url: '/cti/connections',
      payload: {
        driver: 'grandstream_ucm',
        name: 'UCM مرکزی',
        ...address(),
        business_unit_id: harness.ids.unitA,
        events_account: EVENTS,
        control_account: CONTROL,
      },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json<{ id: string }>().id;
    expect(created.json()).toMatchObject({ driver: 'grandstream_ucm', pending_version: 1 });
    const tested = await test(id);
    expect(tested.json()).toMatchObject({
      ok: true,
      state: 'active',
      mode: 'api',
      checks: [
        { name: 'events_login', ok: true },
        { name: 'control_login', ok: true },
      ],
      connection: { driver: 'grandstream_ucm', version: 1, has_control_account: true },
    });
    const logins = stand.requests.filter((request) => request.action === 'login');
    expect(logins.map((request) => request.user)).toEqual([EVENTS.username, CONTROL.username]);

    const ami = await update(id, { driver: 'asterisk_ami', ...address() });
    expect(ami.statusCode).toBe(422);
    expect(ami.json()).toMatchObject({ code: 'DRIVER_MISMATCH' });

    const wrong = { username: EVENTS.username, secret: newSecret() };
    const edited = await update(id, { ...address(), events_account: wrong });
    expect(edited.json()).toMatchObject({
      driver: 'grandstream_ucm',
      version: 1,
      pending_version: 2,
    });
    const failed = await test(id);
    expect(failed.json()).toMatchObject({
      ok: false,
      state: 'failed',
      checks: [
        { name: 'events_login', ok: false, detail: 'UCM login failed: status -37' },
        { name: 'control_login', ok: true },
      ],
      connection: { version: 1, pending_version: null },
    });

    const texts = await leakTexts(harness);
    for (const secret of [EVENTS.secret, CONTROL.secret, wrong.secret])
      expect(texts).not.toContain(secret);
  });
});
