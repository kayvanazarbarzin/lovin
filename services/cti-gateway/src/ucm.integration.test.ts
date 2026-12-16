// @integration — T-530 on a migrated database: the CTI runtime runs a `grandstream_ucm` PBX
// connection against the UCM stand-in. Pushed channel changes become one inbound call with its
// legs (trunk calls are inbound without any context set), call control goes out on the control
// account, queue members answer PBX_CAPABILITY_MISSING while queue status is observed, and the
// connection test logs in to the UCM API with each account.
import { randomBytes, randomUUID } from 'node:crypto';
import { kekFromBytes, storeSecret } from '@lavin/settings';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  startUcmStandIn,
  withClient,
  type LavinDatabase,
  type UcmStandIn,
} from '@lavin/test-kit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { startCtiRuntime, testConnectionVersion } from './index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const connection = randomUUID();
const EVENTS = { username: 'lavinevents', secret: randomBytes(12).toString('base64url') };
const CONTROL = { username: 'lavincontrol', secret: randomBytes(12).toString('base64url') };
const TRUNK = 'PJSIP/trunk_1-00000001';
const AGENT = 'PJSIP/101-00000002';
const kek = kekFromBytes(randomBytes(32));
const errors: string[] = [];
let database: LavinDatabase;
let pool: pg.Pool;
let stand: UcmStandIn;
let runtime: ReturnType<typeof startCtiRuntime>;

const unbridge = (action: string, fields: Record<string, unknown>) => ({
  action,
  chantype: 'unbridge',
  ...fields,
});
const caller = (action: string, state: string) =>
  unbridge(action, {
    channel: TRUNK,
    uniqueid: '1700.1',
    linkedid: '1700.1',
    state,
    callernum: '09121234567',
    connectednum: '101',
    inbound_trunk_name: 'Mokhaberat',
  });
const agent = (action: string, state: string) =>
  unbridge(action, { channel: AGENT, uniqueid: '1700.2', linkedid: '1700.1', state });

async function storeAccount(name: string, account: { username: string; secret: string }) {
  await storeSecret(pool, kek, { tenantId: tenant, name }, JSON.stringify(account));
}

beforeAll(async () => {
  database = await startLavinDatabase();
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool({ ...database.app, max: 6 });
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'ucm', 'UCM')", [tenant]);
  stand = await startUcmStandIn({
    [EVENTS.username]: EVENTS.secret,
    [CONTROL.username]: CONTROL.secret,
  });
  await storeAccount('call.ucm_events', EVENTS);
  await storeAccount('call.ucm_control', CONTROL);
  await storeAccount('call.ucm_wrong', { ...EVENTS, secret: 'not-the-secret' });
  await pool.query(
    `INSERT INTO call.pbx_connection (id, tenant_id, name, driver, host, port, tls,
       events_cred_ref, control_cred_ref, inbound_contexts, status)
     SELECT $1, $2, 'ucm', 'grandstream_ucm', '127.0.0.1', $3, false, e.id, k.id, '{}',
            'disconnected'
       FROM conf.secret_ref e, conf.secret_ref k
      WHERE e.tenant_id = $2 AND e.name = 'call.ucm_events'
        AND k.tenant_id = $2 AND k.name = 'call.ucm_control'`,
    [connection, tenant, stand.port()],
  );
  await pool.query(
    "INSERT INTO call.queue (tenant_id, connection_id, name, skill) VALUES ($1, $2, '6500', 'sales')",
    [tenant, connection],
  );
  runtime = startCtiRuntime({
    pool,
    kek,
    pollMs: 200,
    dialPollMs: 100,
    testPollMs: 1_000,
    queuePollMs: 300,
    onError: (error) => errors.push(error instanceof Error ? error.message : String(error)),
  });
});

afterAll(async () => {
  await runtime?.stop();
  await stand?.close();
  await pool?.end();
  await database?.container.stop();
});

async function callRow() {
  const { rows } = await pool.query<{
    direction: string;
    caller_number: string;
    answered: boolean;
    ended: boolean;
    legs: number;
  }>(
    `SELECT c.direction, c.caller_number, c.answered_at IS NOT NULL AS answered,
            c.ended_at IS NOT NULL AS ended, (SELECT count(*)::int FROM call.leg WHERE call_id = c.id) AS legs
       FROM call.call c WHERE c.connection_id = $1`,
    [connection],
  );
  return rows;
}

describe('Grandstream UCM connection in the CTI runtime (T-530)', () => {
  it('connects and turns pushed channel changes into one inbound call', async () => {
    const status = async () =>
      (await pool.query('SELECT status FROM call.pbx_connection WHERE id = $1', [connection]))
        .rows[0]?.status;
    await vi.waitFor(async () => expect(await status()).toBe('connected'), { timeout: 15_000 });
    await vi.waitFor(() => expect(stand.subscribers()).toBe(1));
    stand.push([caller('add', 'Ring'), agent('add', 'Down')]);
    stand.push([caller('update', 'Up'), agent('update', 'Up')]);
    const bridge = { action: 'add', chantype: 'bridge', channel1: TRUNK, channel2: AGENT };
    stand.push([
      unbridge('delete', { channel: TRUNK }),
      unbridge('delete', { channel: AGENT }),
      bridge,
    ]);
    const expected = { direction: 'inbound', caller_number: '+989121234567', legs: 2 };
    await vi.waitFor(async () =>
      expect(await callRow()).toEqual([{ ...expected, answered: true, ended: false }]),
    );
    const leave = { action: 'delete', chantype: 'bridge', channel: TRUNK, channel2: AGENT };
    stand.push([leave]);
    stand.push([unbridge('delete', { channel: AGENT }), unbridge('delete', { channel: TRUNK })]);
    await vi.waitFor(async () =>
      expect(await callRow()).toEqual([{ ...expected, answered: true, ended: true }]),
    );
    expect(errors).toEqual([]);
  });

  it('call control uses the control account; queue members are PBX_CAPABILITY_MISSING', async () => {
    const driver = runtime.driver(connection);
    await driver?.originate({ extension: '101', number: '09121234567', context: 'from-internal' });
    const dial = stand.requests.find((request) => request.action === 'dialOutbound');
    expect(dial).toMatchObject({
      user: CONTROL.username,
      fields: { caller: '101', outbound: '09121234567' },
    });
    expect(driver?.monitor).toBeUndefined();
    stand.queues.push({ extension: '6500', queue_name: 'Sales', members: '101' });
    stand.queueCalling['6500'] = 1;
    stand.accounts.push({ extension: '101', status: 'InUse' });
    await vi.waitFor(async () => {
      const { rows } = await pool.query(
        'SELECT sync_status, error, waiting, observed FROM call.queue WHERE connection_id = $1',
        [connection],
      );
      expect(rows).toEqual([
        {
          sync_status: 'failed',
          error: 'PBX_CAPABILITY_MISSING',
          waiting: 1,
          observed: [{ name: '101', status: 'InUse', paused: false }],
        },
      ]);
    });
  });

  it('the connection test logs in to the UCM API with each account', async () => {
    const target = { tenant_id: tenant, host: '127.0.0.1', port: stand.port(), tls: false };
    const version = { ...target, driver: 'grandstream_ucm', control_secret: 'call.ucm_control' };
    const passed = await testConnectionVersion(
      { pool, kek },
      { ...version, events_secret: 'call.ucm_events' },
    );
    expect(passed).toMatchObject({
      ok: true,
      checks: [
        { name: 'events_login', ok: true },
        { name: 'control_login', ok: true },
      ],
    });
    const failed = await testConnectionVersion(
      { pool, kek },
      { ...version, events_secret: 'call.ucm_wrong' },
    );
    expect(failed.ok).toBe(false);
    expect(failed.checks[0]).toEqual({
      name: 'events_login',
      ok: false,
      detail: 'UCM login failed: status -37',
    });
    expect(JSON.stringify(failed)).not.toContain(EVENTS.secret);
  });
});
