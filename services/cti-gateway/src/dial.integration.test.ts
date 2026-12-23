// @integration — T-216 click-to-call on an Asterisk 20 test PBX with a SIPp phone on extension 101:
// a dial request is originated through the control account (`write=originate`) and the phone rings
// exactly once even with two gateways polling the same requests, and the recorded call has the
// request id as its linkedid and the request's record (T-606); it stays its agent's call whether the
// customer answers or not, and the customer's leg says which (T-608); a stale request expires
// without ringing; the read-only events account is refused Originate by the PBX itself.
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
import { amiOnce, applyCallEvent, startCtiRuntime, type AmiEndpoint } from './index.ts';

disableRyukOnWindows();
const IMAGE = 'lavin-asterisk:test';
const TRACE = '/tmp/agent-101.log';
const tenant = randomUUID();
const kek = kekFromBytes(randomBytes(32));
const secrets = {
  events: randomBytes(18).toString('base64url'),
  control: randomBytes(18).toString('base64url'),
};
let database: LavinDatabase;
let pool: pg.Pool;
let network: StartedNetwork;
let pbx: StartedTestContainer;
let sipp: StartedTestContainer;
let connectionId: string;
let userId: string;
let runtimes: ReturnType<typeof startCtiRuntime>[] = [];

async function storeAccount(name: string, username: string, secret: string) {
  await storeSecret(pool, kek, { tenantId: tenant, name }, JSON.stringify({ username, secret }));
  const { rows } = await pool.query<{ id: string }>(
    'SELECT id FROM conf.secret_ref WHERE tenant_id = $1 AND name = $2',
    [tenant, name],
  );
  return rows[0]?.id;
}

async function seed() {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'dial', 'Dial')", [
    tenant,
  ]);
  const { rows: users } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, 'agent-101', 'agent101', 'کارشناس ۱۰۱', 'local') RETURNING id`,
    [tenant],
  );
  userId = users[0]?.id ?? '';
  const events = await storeAccount('cti.pbx_events', 'lavin-events', secrets.events);
  const control = await storeAccount('cti.pbx_control', 'lavin-control', secrets.control);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port, tls, events_cred_ref,
       control_cred_ref, inbound_contexts, status)
     VALUES ($1, 'PBX', $2, $3, false, $4, $5, '{from-trunk}', 'disconnected') RETURNING id`,
    [tenant, pbx.getHost(), pbx.getMappedPort(5038), events, control],
  );
  connectionId = rows[0]?.id ?? '';
  await pool.query(
    `INSERT INTO call.agent_extension (tenant_id, connection_id, extension, user_id)
     VALUES ($1, $2, '102', $3)`,
    [tenant, connectionId, userId],
  );
}

interface Dial {
  age?: string;
  related?: [type: string, id: string];
  /** The asking agent's extension; 101 rings and never answers, 102 answers. */
  extension?: '101' | '102';
}

/** The row the API writes for a click-to-call request, made from `related` when given. */
async function requestDial(number: string, dial: Dial = {}) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO call.dial_request (tenant_id, requested_by, idempotency_key, connection_id,
       extension, number, requested_at, related_type, related_id)
     VALUES ($1, $2, $3, $4, $5, $6, now() - $7::interval, $8, $9) RETURNING id`,
    [
      tenant,
      userId,
      randomUUID(),
      connectionId,
      dial.extension ?? '101',
      number,
      dial.age ?? '0 seconds',
      ...(dial.related ?? [null, null]),
    ],
  );
  return rows[0]?.id ?? '';
}

const status = async (id: string) =>
  (await pool.query<{ status: string }>('SELECT status FROM call.dial_request WHERE id = $1', [id]))
    .rows[0]?.status;

/** The dialed call once it has ended, with the legs that rang, the agent's first. */
async function endedCall(requestId: string) {
  const values = [connectionId, requestId];
  const where = 'c.connection_id = $1 AND c.linkedid = $2';
  await vi.waitFor(
    async () => {
      const ended = await pool.query(
        `SELECT 1 FROM call.call c WHERE ${where} AND c.ended_at IS NOT NULL`,
        values,
      );
      expect(ended.rowCount).toBe(1);
    },
    { timeout: 30_000 },
  );
  const call = await pool.query(
    `SELECT c.extension, c.agent_user_id, c.disposition FROM call.call c WHERE ${where}`,
    values,
  );
  const legs = await pool.query(
    `SELECT l.extension, l.disposition, l.answered_at IS NOT NULL AS talked
       FROM call.leg l JOIN call.call c ON c.id = l.call_id
      WHERE ${where} AND l.ringing_at IS NOT NULL ORDER BY l.ringing_at`,
    values,
  );
  return { call: call.rows[0], legs: legs.rows };
}

/** INVITEs the SIPp phone on 101 has received so far. */
async function invites() {
  const result = await sipp.exec(['sh', '-c', `grep -c '^INVITE ' ${TRACE} || true`]);
  return Number(result.output.trim() || 0);
}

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
  sipp = await new GenericContainer(IMAGE)
    .withNetwork(network)
    .withNetworkAliases('sipp')
    .withCommand(['sipp'])
    .start();
  pbx = await startOnFreePorts(async () =>
    new GenericContainer(IMAGE)
      .withNetwork(network)
      .withNetworkAliases('pbx')
      .withEnvironment({ AMI_EVENTS_SECRET: secrets.events, AMI_CONTROL_SECRET: secrets.control })
      .withExposedPorts({ container: 5038, host: await freePort() })
      .withWaitStrategy(Wait.forLogMessage(/Asterisk Ready/))
      .start(),
  );
  await sleep(3_000); // PJSIP finishes loading just after "Asterisk Ready".
  await seed();
  // The phone on 101 rings and never answers; every SIP message it gets goes to TRACE.
  await sipp.exec([
    'sh',
    '-c',
    `nohup sipp -sf /sipp/ring.xml -p 5071 -m 5 -nostdin -timeout 120s -trace_msg -message_file ${TRACE} >/dev/null 2>&1 &`,
  ]);
  // 102 answers, as the agent and as the customer of 09120000102; 103 is a customer who does not.
  for (const phone of ['-sn uas -p 5072', '-sf /sipp/ring.xml -p 5073'])
    await sipp.exec([
      'sh',
      '-c',
      `nohup sipp ${phone} -m 5 -nostdin -timeout 120s >/dev/null 2>&1 &`,
    ]);
  // Two gateways on the same database: a request must still be dialled once.
  runtimes = [0, 1].map(() =>
    startCtiRuntime({ pool, kek, pollMs: 300, dialPollMs: 50, onError: () => undefined }),
  );
  await vi.waitFor(() => expect(runtimes.every((r) => r.running().length === 1)).toBe(true), {
    timeout: 30_000,
  });
}, 900_000);

afterAll(async () => {
  await Promise.all(runtimes.map((runtime) => runtime.stop()));
  await pool?.end();
  await Promise.all([pbx?.stop(), sipp?.stop()]);
  await database?.container.stop();
  await network?.stop();
});

describe('click-to-call through the control account', () => {
  it('a stale request expires and never rings', async () => {
    const id = await requestDial('09121110000', { age: '2 minutes' });
    await vi.waitFor(async () => expect(await status(id)).toBe('expired'), { timeout: 10_000 });
    expect(await invites()).toBe(0);
  });

  it('a request is originated once: the phone rings once, the call keeps its record', async () => {
    const dealId = randomUUID();
    const id = await requestDial('09121234567', { related: ['deal', dealId] });
    await vi.waitFor(async () => expect(await status(id)).toBe('sent'), { timeout: 15_000 });
    await vi.waitFor(async () => expect(await invites()).toBe(1), { timeout: 15_000 });
    await sleep(3_000); // a second originate would ring again within this window
    expect(await invites()).toBe(1);
    const call = await pool.query(
      'SELECT related_type, related_id FROM call.call WHERE connection_id = $1 AND linkedid = $2',
      [connectionId, id],
    );
    expect(call.rows).toEqual([{ related_type: 'deal', related_id: dealId }]);
  });

  it("stays its agent's call when the customer answers; the customer's leg has the talk", async () => {
    const id = await requestDial('09120000102', { extension: '102' });
    const { call, legs } = await endedCall(id);
    expect(call).toEqual({ extension: '102', agent_user_id: userId, disposition: 'answered' });
    expect(legs).toEqual([
      { extension: '102', disposition: 'answered', talked: true },
      { extension: '09120000102', disposition: 'answered', talked: true },
    ]);
  });

  it("a customer who does not answer: the customer's leg is missed", async () => {
    const id = await requestDial('09120000103', { extension: '102' });
    const { call, legs } = await endedCall(id);
    expect(call).toMatchObject({ extension: '102', agent_user_id: userId });
    expect(legs).toEqual([
      { extension: '102', disposition: 'answered', talked: true },
      { extension: '09120000103', disposition: 'missed', talked: false },
    ]);
  });

  it('a transfer to a colleague moves the call to them; calling a colleague does not', async () => {
    const { rows } = await pool.query<{ id: string }>(
      `WITH colleague AS (
         INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
         VALUES ($1, 'agent-104', 'agent104', 'همکار ۱۰۴', 'local') RETURNING id)
       INSERT INTO call.agent_extension (tenant_id, connection_id, extension, user_id)
       SELECT $1, $2, '104', id FROM colleague RETURNING user_id AS id`,
      [tenant, connectionId],
    );
    const agentAfter = async (number: string, answering: string[]) => {
      const id = await requestDial(number, { extension: '102', age: '2 minutes' });
      const connection = { id: connectionId, tenantId: tenant, inboundContexts: [] };
      const at = new Date();
      const first = { uniqueid: id, linkedid: id, channel: 'Local/102', callerNumber: null };
      const channel = { ...first, exten: '102', context: 'from-internal', up: false, at };
      await applyCallEvent(pool, connection, { kind: 'channel', channel });
      for (const extension of answering) {
        const leg = { uniqueid: `${id}-${extension}`, linkedid: id, at };
        await applyCallEvent(pool, connection, { kind: 'dial', ...leg, extension });
        const end = { kind: 'dialEnd', disposition: 'answered' } as const;
        await applyCallEvent(pool, connection, { ...end, ...leg });
      }
      const call = await pool.query('SELECT agent_user_id FROM call.call WHERE linkedid = $1', [
        id,
      ]);
      return call.rows[0]?.agent_user_id as string;
    };
    expect(await agentAfter('09121234567', ['102', '09121234567', '104'])).toBe(rows[0]?.id);
    expect(await agentAfter('104', ['102', '104'])).toBe(userId);
  });

  it('the read-only events account cannot originate', async () => {
    const readOnly: AmiEndpoint = {
      host: pbx.getHost(),
      port: pbx.getMappedPort(5038),
      tls: false,
      username: 'lavin-events',
      secret: secrets.events,
    };
    const originate = {
      Action: 'Originate',
      Channel: 'Local/101@from-internal',
      Exten: '09121234567',
      Context: 'from-internal',
      Priority: '1',
      Async: 'true',
    };
    await expect(amiOnce(readOnly, originate)).rejects.toThrow(/permission denied/i);
  });
});
