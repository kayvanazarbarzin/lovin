// @integration — ADR-005 §CTI 8: two Asterisk 20 PBXs and SIPp in Testcontainers, the CTI runtime
// (PbxDriver per `call.pbx_connection` row) writing to a migrated Lavin database. AT-05
// (simultaneous calls on two PBXs) and two network drops (TCP stall; calls that end while the
// connection is disabled) must leave no duplicates; rows start and stop workers without restart.
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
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
import { PbxControlUnavailableError, startCtiRuntime } from './index.ts';

disableRyukOnWindows();
type Name = 'a' | 'b';
const IMAGE = 'lavin-asterisk:test';
const run = promisify(execFile);
const tenant = randomUUID();
const kek = kekFromBytes(randomBytes(32));
const containers = {} as Record<Name, StartedTestContainer>;
const connections = {} as Record<Name, { id: string }>;
let runtime: ReturnType<typeof startCtiRuntime>;
let database: LavinDatabase;
let pool: pg.Pool;
let network: StartedNetwork;
let sipp: StartedTestContainer;
const errors: string[] = [];

async function startPbx(name: Name) {
  const secret = randomBytes(18).toString('base64url');
  containers[name] = await startOnFreePorts(async () =>
    new GenericContainer(IMAGE)
      .withNetwork(network)
      .withNetworkAliases(`pbx-${name}`)
      .withEnvironment({ AMI_EVENTS_SECRET: secret })
      .withExposedPorts({ container: 5038, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Asterisk Ready/))
      .start(),
  );
  const credential = JSON.stringify({ username: 'lavin-events', secret });
  await storeSecret(pool, kek, { tenantId: tenant, name: `cti.pbx_${name}_ami` }, credential);
}

/** Adds the connection row the way an admin does; the running runtime picks it up. */
async function addConnection(name: Name) {
  const container = containers[name];
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO call.pbx_connection
       (tenant_id, name, host, port, tls, events_cred_ref, inbound_contexts, status)
     SELECT $1, $2, $3, $4, false, id, '{from-trunk}', 'disconnected'
       FROM conf.secret_ref WHERE tenant_id = $1 AND name = $5 RETURNING id`,
    [
      tenant,
      `PBX ${name}`,
      container.getHost(),
      container.getMappedPort(5038),
      `cti.pbx_${name}_ami`,
    ],
  );
  connections[name] = { id: rows[0]?.id ?? '' };
}

const health = (name: Name) => runtime.driver(connections[name].id)?.health();

async function setStatus(name: Name, status: 'disabled' | 'disconnected') {
  await pool.query('UPDATE call.pbx_connection SET status = $2 WHERE id = $1', [
    connections[name].id,
    status,
  ]);
}

/** Waits until the runtime has logged in to the connection (and resynced) at least once more. */
const connected = (name: Name, after = 0) =>
  vi.waitFor(() => expect(health(name)?.connects ?? 0).toBeGreaterThan(after), {
    timeout: 30_000,
    interval: 200,
  });

/** `count` simultaneous inbound calls that hang up after `holdMs`. */
function dial(name: Name, count: number, holdMs: number) {
  const n = String(count);
  // Run under a shell: SIPp's exit status is unreliable without one in `docker exec`.
  const command = `sipp pbx-${name}:5060 -sf /sipp/inbound.xml -s 1000 -m ${n} -l ${n} -r ${n} -d ${holdMs} -nostdin -timeout 90s >/dev/null 2>&1`;
  return sipp.exec(['sh', '-c', command]);
}

async function calls(name: Name, open?: boolean) {
  const { rows } = await pool.query<{
    id: string;
    linkedid: string;
    disposition: string | null;
    caller_number: string;
    direction: string;
  }>(
    `SELECT id, linkedid, disposition, caller_number, direction FROM call.call
      WHERE connection_id = $1 AND ($2::boolean IS NULL OR (ended_at IS NULL) = $2)`,
    [connections[name].id, open ?? null],
  );
  return rows;
}

/** Outbox events per (call, type) and the legs per call: all must be exactly one / consistent. */
async function duplicates() {
  const { rows } = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM (SELECT 1 FROM evnt.outbox WHERE aggregate_type = 'call'
       GROUP BY aggregate_id, event_type HAVING count(*) > 1) d`,
  );
  return rows[0]?.n;
}

const settled = (name: Name, total: number) =>
  vi.waitFor(
    async () => {
      expect(await calls(name, true)).toHaveLength(0);
      expect(await calls(name)).toHaveLength(total);
    },
    { timeout: 45_000, interval: 250 },
  );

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
  await Promise.all([startPbx('a'), startPbx('b')]);
  sipp = await new GenericContainer(IMAGE).withNetwork(network).withCommand(['sipp']).start();
  await sleep(3_000); // PJSIP finishes loading just after "Asterisk Ready".
  runtime = startCtiRuntime({
    pool,
    kek,
    pollMs: 300,
    heartbeatMs: 1_000,
    onError: (error) => errors.push(error instanceof Error ? error.message : String(error)),
  });
}, 900_000);

afterAll(async () => {
  await runtime?.stop();
  await pool?.end();
  await Promise.all([containers.a?.stop(), containers.b?.stop(), sipp?.stop()]);
  await database?.container.stop();
  await network?.stop();
}, 120_000);

describe('CTI gateway on two Asterisk PBXs', () => {
  it('adding connection rows starts their workers without a restart', async () => {
    expect(runtime.running()).toEqual([]);
    await Promise.all([addConnection('a'), addConnection('b')]);
    await Promise.all([connected('a'), connected('b')]);
    expect(runtime.running().sort()).toEqual([connections.a.id, connections.b.id].sort());
  });

  it('AT-05: simultaneous calls on two PBXs stay separate; one event per transition', async () => {
    const results = await Promise.all([dial('a', 5, 1_500), dial('b', 5, 1_500)]);
    expect(results.map((result) => result.exitCode)).toEqual([0, 0]);
    await Promise.all([settled('a', 5), settled('b', 5)]).catch((error: unknown) => {
      throw new Error(`calls not stored; gateway errors: ${errors.join(' | ') || 'none'}`, {
        cause: error,
      });
    });
    for (const name of ['a', 'b'] as const) {
      for (const call of await calls(name)) {
        expect(call).toMatchObject({
          disposition: 'answered',
          caller_number: '+989121234567',
          direction: 'inbound',
        });
      }
    }
    const linkedB = new Set((await calls('b')).map((call) => call.linkedid));
    const shared = (await calls('a')).filter((call) => linkedB.has(call.linkedid)).length;
    console.info(`AT-05: ${shared} linkedid value(s) occur on both PBXs, stored as separate calls`);
    expect(errors).toEqual([]);
    expect(await duplicates()).toBe(0);
  });

  it('TCP stall (PBX paused past the heartbeat): reconnect, resync, no duplicates', async () => {
    const before = health('a')?.connects ?? 0;
    const placing = dial('a', 3, 12_000);
    await vi.waitFor(async () => expect(await calls('a', true)).toHaveLength(3), {
      timeout: 20_000,
      interval: 200,
    });
    await run('docker', ['pause', containers.a.getId()]);
    await sleep(5_000);
    await run('docker', ['unpause', containers.a.getId()]);
    expect((await placing).exitCode).toBe(0);
    await settled('a', 8);
    expect(health('a')?.connects).toBeGreaterThan(before);
    expect(await duplicates()).toBe(0);
  });

  it('disabling a row stops its worker; calls that ended meanwhile are closed once on re-enable', async () => {
    const placing = dial('a', 2, 3_000);
    await vi.waitFor(async () => expect(await calls('a', true)).toHaveLength(2), {
      timeout: 20_000,
      interval: 200,
    });
    await setStatus('a', 'disabled');
    await vi.waitFor(() => expect(runtime.running()).toEqual([connections.b.id]), {
      timeout: 10_000,
      interval: 100,
    });
    expect((await placing).exitCode).toBe(0);
    const missed = (await calls('a', true)).map((call) => call.id);
    expect(missed).toHaveLength(2);
    const status = await pool.query<{ status: string }>(
      'SELECT status FROM call.pbx_connection WHERE id = $1',
      [connections.a.id],
    );
    expect(status.rows[0]?.status).toBe('disabled');
    await setStatus('a', 'disconnected');
    await connected('a');
    await settled('a', 10);
    expect(await duplicates()).toBe(0);
    // Their hangups were never seen: closed at the resync, end time marked estimated (T-214 b).
    const closed = await pool.query<{ end_estimated: boolean }>(
      'SELECT end_estimated FROM call.call WHERE id = ANY($1) AND ended_at IS NOT NULL',
      [missed],
    );
    expect(closed.rows).toEqual([{ end_estimated: true }, { end_estimated: true }]);
    await vi.waitFor(async () => {
      const { rows } = await pool.query<{ status: string }>(
        'SELECT status FROM call.pbx_connection WHERE id = $1',
        [connections.a.id],
      );
      expect(rows[0]?.status).toBe('connected');
    });
  });

  it('driver: status reads on the events account; no call control without a control account', async () => {
    const driver = runtime.driver(connections.b.id);
    expect(await driver?.getAgentState({ extension: '101', context: 'from-trunk' })).toMatchObject({
      extension: '101',
    });
    await expect(
      driver?.originate({ extension: '101', number: '09121234567', context: 'from-trunk' }),
    ).rejects.toBeInstanceOf(PbxControlUnavailableError);
  });
});
