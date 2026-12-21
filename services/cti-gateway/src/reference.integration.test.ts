// @integration — PRD §9.3 reference test (T-214): two Asterisk 20 PBXs, SIPp as caller and as
// agent phones 101–103, the CTI runtime writing to a migrated database. Inbound call transferred
// between extensions, missed call, and an AMI link cut while a transfer happens: correct legs and
// dispositions, no duplicate rows or events, call events in `aggregate_version` order.
// T-580: CEL `LINKEDID_END` and DialEnd reach AMI by separate Asterisk paths, so on a loaded
// host the call can end before its leg's DialEnd arrives; the leg is closed a moment later.
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { kekFromBytes, storeSecret } from '@lavin/settings';
import {
  disableRyukOnWindows,
  freePort,
  MIGRATIONS_DIR,
  startLavinDatabase,
  startOnFreePorts,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import pg from 'pg';
import {
  GenericContainer,
  Network,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { applyCallEvent, startCtiRuntime } from './index.ts';

disableRyukOnWindows();
type Name = 'a' | 'b';
const IMAGE = 'lavin-asterisk:test';
const tenant = randomUUID();
const kek = kekFromBytes(randomBytes(32));
const pbx = {} as Record<Name, { container: StartedTestContainer; id: string }>;
let database: LavinDatabase;
let pool: pg.Pool;
let network: StartedNetwork;
let sipp: StartedTestContainer;
let runtime: ReturnType<typeof startCtiRuntime>;
const errors: string[] = [];

async function startPbx(name: Name) {
  const secret = randomBytes(18).toString('base64url');
  const container = await startOnFreePorts(async () =>
    new GenericContainer(IMAGE)
      .withNetwork(network)
      .withNetworkAliases(`pbx-${name}`)
      .withEnvironment({ AMI_EVENTS_SECRET: secret })
      .withExposedPorts({ container: 5038, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Asterisk Ready/))
      .start(),
  );
  const credential = JSON.stringify({ username: 'lavin-events', secret });
  const ref = `cti.pbx_${name}_ami`;
  await storeSecret(pool, kek, { tenantId: tenant, name: ref }, credential);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO call.pbx_connection
       (tenant_id, name, host, port, tls, events_cred_ref, inbound_contexts, status)
     SELECT $1, $2, $3, $4, false, id, '{from-trunk}', 'disconnected'
       FROM conf.secret_ref WHERE tenant_id = $1 AND name = $5 RETURNING id`,
    [tenant, `PBX ${name}`, container.getHost(), container.getMappedPort(5038), ref],
  );
  pbx[name] = { container, id: rows[0]?.id ?? '' };
}

/** Runs a shell line in the SIPp container (its exit status is reliable only under a shell). */
async function sh(command: string) {
  const result = await sipp.exec(['sh', '-c', `${command} >/dev/null 2>&1`]);
  return result.exitCode;
}

const agent = (port: number, calls: number, scenario = '-sn uas') =>
  sh(`sipp ${scenario} -p ${port} -m ${calls} -nostdin -timeout 40s`);
const caller = (name: Name, scenario: string, service: string, holdMs = 1_000) =>
  sh(
    `sipp pbx-${name}:5060 -sf /sipp/${scenario}.xml -s ${service} -m 1 -d ${holdMs} -nostdin -timeout 30s`,
  );

interface CallRow {
  id: string;
  disposition: string | null;
  extension: string | null;
  answered: boolean;
  end_estimated: boolean;
}

async function callsOf(name: Name, service: string) {
  const { rows } = await pool.query<CallRow & { open: boolean }>(
    `SELECT id, disposition, extension, answered_at IS NOT NULL AS answered, ended_at IS NULL AS open,
            end_estimated
       FROM call.call WHERE connection_id = $1 AND callee_number = $2`,
    [pbx[name].id, service],
  );
  return rows;
}

const ended = (name: Name, service: string) =>
  vi.waitFor(
    async () => {
      const rows = await callsOf(name, service);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.open).toBe(false);
      return rows[0] as CallRow;
    },
    { timeout: 45_000, interval: 250 },
  );

async function legs(callId: string) {
  const { rows } = await pool.query<{
    extension: string | null;
    disposition: string | null;
    answered: boolean;
  }>(
    `SELECT extension, disposition, answered_at IS NOT NULL AS answered FROM call.leg
      WHERE call_id = $1 AND extension ~ '^10[0-9]$' ORDER BY started_at`,
    [callId],
  );
  return rows;
}

/** The call's events in version order: exactly started → answered? → ended, versions rising. */
async function events(callId: string) {
  const { rows } = await pool.query<{ event_type: string; version: number; disposition: string }>(
    `SELECT event_type, aggregate_version::int AS version, payload->>'disposition' AS disposition
       FROM evnt.outbox WHERE aggregate_type = 'call' AND aggregate_id = $1 ORDER BY aggregate_version`,
    [callId],
  );
  return rows;
}

async function duplicates() {
  const { rows } = await pool.query<{ n: number }>(
    `SELECT (SELECT count(*) FROM (SELECT 1 FROM evnt.outbox WHERE aggregate_type = 'call'
               GROUP BY aggregate_id, event_type HAVING count(*) > 1) e)
          + (SELECT count(*) FROM (SELECT 1 FROM evnt.outbox WHERE aggregate_type = 'call'
               GROUP BY aggregate_id, aggregate_version HAVING count(*) > 1) v) AS n`,
  );
  return Number(rows[0]?.n);
}

const connects = (name: Name) => runtime.driver(pbx[name].id)?.health().connects ?? 0;

beforeAll(async () => {
  network = await new Network().start();
  const context = resolve(import.meta.dirname, '../../../infra/compose/asterisk');
  const [db] = await Promise.all([
    startLavinDatabase(),
    GenericContainer.fromDockerfile(context).build(IMAGE, { deleteOnExit: false }),
  ]);
  database = db;
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool(database.app);
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'cti', 'CTI')", [tenant]);
  sipp = await new GenericContainer(IMAGE)
    .withNetwork(network)
    .withNetworkAliases('sipp')
    .withCommand(['sipp'])
    .start();
  await Promise.all([startPbx('a'), startPbx('b')]);
  await sleep(3_000); // PJSIP finishes loading just after "Asterisk Ready".
  runtime = startCtiRuntime({
    pool,
    kek,
    pollMs: 300,
    heartbeatMs: 1_000,
    onError: (error) => errors.push(error instanceof Error ? error.message : String(error)),
  });
  await vi.waitFor(() => expect(connects('a') * connects('b')).toBeGreaterThan(0), {
    timeout: 30_000,
  });
}, 900_000);

afterAll(async () => {
  await runtime?.stop();
  await pool?.end();
  await Promise.all([pbx.a?.container.stop(), pbx.b?.container.stop(), sipp?.stop()]);
  await database?.container.stop();
  await network?.stop();
}, 120_000);

describe('PRD §9.3 reference test on two PBXs', () => {
  it('inbound call transferred 101 → 102 on each PBX: one call each, two agent legs', async () => {
    // One PBX after the other: the agent phones are one SIPp each, shared by both PBXs.
    for (const name of ['a', 'b'] as const) {
      const codes = await Promise.all([
        agent(5071, 1),
        agent(5072, 1),
        caller(name, 'inbound', '2000', 4_000),
      ]);
      expect(codes).toEqual([0, 0, 0]);
    }
    for (const name of ['a', 'b'] as const) {
      const call = await ended(name, '2000');
      expect(call).toMatchObject({
        disposition: 'answered',
        extension: '102',
        answered: true,
        end_estimated: false,
      });
      expect(await legs(call.id)).toEqual([
        { extension: '101', disposition: 'answered', answered: true },
        { extension: '102', disposition: 'answered', answered: true },
      ]);
      expect(await events(call.id)).toEqual([
        { event_type: 'call.started.v1', version: 1, disposition: null },
        { event_type: 'call.answered.v1', version: 2, disposition: null },
        { event_type: 'call.ended.v1', version: 3, disposition: 'answered' },
      ]);
    }
    expect(errors).toEqual([]);
  });

  it('missed call: agent 103 rings out, the caller is never answered', async () => {
    for (const name of ['a', 'b'] as const) {
      const codes = await Promise.all([
        agent(5073, 1, '-sf /sipp/ring.xml'),
        caller(name, 'missed', '3000'),
      ]);
      expect(codes).toEqual([0, 0]);
    }
    for (const name of ['a', 'b'] as const) {
      const call = await ended(name, '3000');
      expect(call).toMatchObject({ disposition: 'missed', extension: null, answered: false });
      await vi.waitFor(
        async () =>
          expect(await legs(call.id)).toEqual([
            { extension: '103', disposition: 'missed', answered: false },
          ]),
        { timeout: 5_000, interval: 100 },
      );
      expect(await events(call.id)).toEqual([
        { event_type: 'call.started.v1', version: 1, disposition: null },
        { event_type: 'call.ended.v1', version: 2, disposition: 'missed' },
      ]);
    }
    expect(errors).toEqual([]);
  });

  it('a DialEnd after LINKEDID_END still closes its leg; the call keeps its end disposition', async () => {
    const connection = { id: pbx.b.id, tenantId: tenant, inboundContexts: ['from-trunk'] };
    const at = new Date();
    const ids = { linkedid: 'late.1', at };
    const channel = { ...ids, uniqueid: 'late.1', channel: 'PJSIP/trunk-1', up: false };
    const steps = [
      {
        kind: 'channel',
        channel: { ...channel, callerNumber: null, exten: '3001', context: 'from-trunk' },
      },
      { kind: 'dial', ...ids, uniqueid: 'late.2', extension: '103' },
      { kind: 'callEnd', ...ids },
      { kind: 'dialEnd', ...ids, uniqueid: 'late.2', disposition: 'busy' },
    ] as const;
    for (const step of steps) await applyCallEvent(pool, connection, step);
    const [call] = await callsOf('b', '3001');
    expect(call).toMatchObject({ open: false, disposition: 'missed' });
    expect(await legs(call?.id ?? '')).toEqual([
      { extension: '103', disposition: 'busy', answered: false },
    ]);
  });

  it('AMI link cut while a call is transferred: resync, one call, no duplicates', async () => {
    const earlier = new Set((await callsOf('a', '2000')).map((call) => call.id));
    const fresh = async () => (await callsOf('a', '2000')).filter((call) => !earlier.has(call.id));
    const placing = Promise.all([
      agent(5071, 1),
      agent(5072, 1),
      caller('a', 'inbound', '2000', 8_000),
    ]);
    await vi.waitFor(async () => expect(await fresh()).toHaveLength(1), {
      timeout: 20_000,
      interval: 100,
    });
    // Cut: the gateway loses AMI for 4 s; the transfer 101 → 102 happens while it is away.
    const setStatus = (status: string) =>
      pool.query('UPDATE call.pbx_connection SET status = $2 WHERE id = $1', [pbx.a.id, status]);
    await setStatus('disabled');
    await vi.waitFor(() => expect(runtime.running()).toEqual([pbx.b.id]), { timeout: 5_000 });
    await sleep(4_000);
    await setStatus('disconnected');
    expect(await placing).toEqual([0, 0, 0]);
    await vi.waitFor(
      async () => {
        const [call] = await fresh();
        expect(call?.open).toBe(false);
      },
      { timeout: 45_000, interval: 250 },
    );
    const [call] = await fresh();
    expect(call?.disposition).toBe('answered');
    expect(await callsOf('a', '2000')).toHaveLength(earlier.size + 1);
    expect(
      (await events(call?.id ?? '')).map((event) => `${event.version}:${event.event_type}`),
    ).toEqual(['1:call.started.v1', '2:call.answered.v1', '3:call.ended.v1']);
    expect(await duplicates()).toBe(0);
  });
});
