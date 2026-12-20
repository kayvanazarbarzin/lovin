// @integration — T-520 on the Asterisk 20 test PBX (queue `support`: static member 102 with penalty
// 10, ringall), two CTI runtimes on one migrated DB and the API with `feature.cti.queues` on. An
// admin gives agent 101 the queue's skill; the gateway makes 101 a member with penalty 0, so a
// queue call rings 101 and never 102; the caller gives up and the follow-up opens exactly one
// callback task with a due time; a scheduled dial fires once within 60 s of its time; a driver
// without queue member control answers PBX_CAPABILITY_MISSING; queue status is for supervisors.
import { randomBytes, randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { startCtiRuntime, syncQueues, type PbxDriver } from '@lavin/cti-gateway';
import type { EventEnvelope } from '@lavin/events';
import { isFeatureEnabled, kekFromBytes, storeSecret } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  type TestPerson,
} from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { callFollowUp, ctiRoutes } from './modules/cti/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';
import {
  abandonedCall,
  invites,
  ringingPhone,
  startTestPbx,
  type TestPbx,
} from './test-support/pbx.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const kek = kekFromBytes(randomBytes(32));
let pool: pg.Pool;
let stopDatabase: () => Promise<void>;
let pbx: TestPbx;
let app: Awaited<ReturnType<typeof buildApp>>;
let runtimes: ReturnType<typeof startCtiRuntime>[] = [];
const ids = { connection: '', idle: '' };
const people: Record<'admin' | 'supervisor' | 'agent101' | 'agent102' | 'nobody', TestPerson> =
  {} as never;

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function account(name: string, username: string, secret: string) {
  await storeSecret(pool, kek, { tenantId: tenant, name }, JSON.stringify({ username, secret }));
  return one('SELECT id FROM conf.secret_ref WHERE tenant_id = $1 AND name = $2', [tenant, name]);
}

async function seedPbx() {
  const events = await account('cti.events', 'lavin-events', pbx.secrets.events);
  const control = await account('cti.control', 'lavin-control', pbx.secrets.control);
  const insert = `INSERT INTO call.pbx_connection (tenant_id, name, host, port, tls, events_cred_ref,
      control_cred_ref, inbound_contexts, status) VALUES ($1, $2, $3, $4, false, $5, $6,
      '{from-trunk}', $7) RETURNING id`;
  const host = [pbx.pbx.getHost(), pbx.pbx.getMappedPort(5038)];
  ids.connection = await one(insert, [tenant, 'PBX', ...host, events, control, 'disconnected']);
  // A second, disabled connection no runtime runs: the capability check drives it by hand.
  ids.idle = await one(insert, [tenant, 'Other PBX', ...host, events, control, 'disabled']);
  for (const [person, extension] of [
    [people.agent101, '101'],
    [people.agent102, '102'],
  ] as const) {
    await pool.query(
      'INSERT INTO call.agent_extension (tenant_id, connection_id, extension, user_id) VALUES ($1, $2, $3, $4)',
      [tenant, ids.connection, extension, person.id],
    );
  }
}

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'queues', 'صف')", [
    tenant,
  ]);
  const unit = await one(
    'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id',
    [tenant, 'واحد'],
  );
  const team = await one(
    'INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
    [tenant, unit, 'پشتیبانی'],
  );
  const person = (role: string) => createPerson(pool, issuer, { tenantId: tenant, role });
  people.admin = await person('system_admin');
  people.supervisor = await createPerson(pool, issuer, {
    tenantId: tenant,
    role: 'support_supervisor',
    teams: [team],
    businessUnitId: unit,
  });
  people.agent101 = await person('cti_operator');
  people.agent102 = await person('cti_operator');
  people.nobody = await person('viewer');
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.cti.queues', $1, 'prod', 'true', 1, 'active', $2)`,
    [tenant, people.admin.id],
  );
  const board = await one(
    "INSERT INTO task.board (tenant_id, key, name) VALUES ($1, 'callcenter', 'مرکز تماس') RETURNING id",
    [tenant],
  );
  await pool.query(
    "INSERT INTO task.board_column (board_id, key, name, position) VALUES ($1, 'todo', 'انجام', 0)",
    [board],
  );
  await seedPbx();
}

beforeAll(async () => {
  pbx = await startTestPbx();
  const started = await startMigratedDatabase(12);
  pool = started.pool;
  stopDatabase = () => started.database.container.stop().then(() => undefined);
  const issuer = await createTestIssuer();
  await seed(issuer);
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    features: { enabled: (tenantId, key) => isFeatureEnabled(pool, tenantId, key) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [ctiRoutes({ pool, audit })],
  });
  await Promise.all([ringingPhone(pbx, '101'), ringingPhone(pbx, '102')]);
  const options = { pool, kek, pollMs: 300, dialPollMs: 100, queuePollMs: 300 };
  runtimes = [0, 1].map(() => startCtiRuntime({ ...options, onError: () => undefined }));
  await vi.waitFor(() => expect(runtimes.every((r) => r.running().length === 1)).toBe(true), {
    timeout: 30_000,
  });
}, 900_000);

afterAll(async () => {
  await Promise.all(runtimes.map((runtime) => runtime.stop()));
  await app?.close();
  await pool?.end();
  await stopDatabase?.();
  await pbx?.stop();
});

const send = (who: TestPerson, method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) =>
  app.inject({
    method,
    url: `/api/v1${url}`,
    headers: who.headers,
    ...(payload ? { payload } : {}),
  });

const queueRow = async (connection: string) =>
  (
    await pool.query<{ sync_status: string; error: string | null; members: unknown[] }>(
      'SELECT sync_status, error, members FROM call.queue WHERE connection_id = $1',
      [connection],
    )
  ).rows[0];

/** The follow-up consumer on the call's `call.ended.v1` — twice, as a redelivery would. */
async function followUp(callId: string) {
  const { rows } = await pool.query<Record<string, unknown>>(
    "SELECT * FROM evnt.outbox WHERE event_type = 'call.ended.v1' AND aggregate_id = $1",
    [callId],
  );
  const row = rows[0] ?? {};
  const event = {
    ...row,
    event_id: row['id'],
    occurred_at: (row['occurred_at'] as Date).toISOString(),
  } as unknown as EventEnvelope;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await callFollowUp()(event, client);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  }
}

describe('T-520 skill queues, callbacks and scheduled calls', () => {
  it('rings the skilled agent first and turns the abandoned call into one callback task', async () => {
    const queue = { connection_id: ids.connection, name: 'support', skill: 'billing' };
    expect((await send(people.supervisor, 'PUT', '/cti/queues', queue)).statusCode).toBe(403);
    expect((await send(people.admin, 'PUT', '/cti/queues', queue)).statusCode).toBe(200);
    const skills = { skills: [{ skill: 'billing', level: 5 }] };
    const put = await send(people.admin, 'PUT', `/cti/agents/${people.agent101.id}/skills`, skills);
    expect(put.statusCode).toBe(200);
    await vi.waitFor(
      async () =>
        expect(await queueRow(ids.connection)).toMatchObject({
          sync_status: 'synced',
          members: [{ extension: '101', penalty: 0 }],
        }),
      { timeout: 20_000 },
    );
    expect(await abandonedCall(pbx, '4000', 7_000)).toBe(0);
    const call = await vi.waitFor(
      async () => {
        const { rows } = await pool.query<{ id: string; ended_at: Date | null }>(
          "SELECT id, ended_at FROM call.call WHERE callee_number = '4000'",
        );
        expect(rows[0]?.ended_at).toBeTruthy();
        return rows[0] as { id: string; ended_at: Date };
      },
      { timeout: 30_000, interval: 250 },
    );
    const { rows: legs } = await pool.query<{ extension: string }>(
      "SELECT DISTINCT extension FROM call.leg WHERE call_id = $1 AND extension ~ '^10[0-9]$'",
      [call.id],
    );
    expect(legs.map((leg) => leg.extension)).toEqual(['101']);
    expect(await invites(pbx, '102')).toBe(0);
    await followUp(call.id);
    const { rows: tasks } = await pool.query<{ due_at: Date; related_id: string }>(
      'SELECT due_at, related_id FROM task.task WHERE tenant_id = $1',
      [tenant],
    );
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.due_at.getTime()).toBe(call.ended_at.getTime() + 60 * 60_000);
  });

  it('shows queue status to supervisors and tenant-wide connection admins only', async () => {
    await vi.waitFor(
      async () => {
        const reply = await send(people.supervisor, 'GET', '/cti/queues');
        expect(reply.statusCode).toBe(200);
        const [item] = reply.json<{ items: { observed: { name: string }[] | null }[] }>().items;
        expect(item?.observed?.map((member) => member.name)).toContain('101');
      },
      { timeout: 10_000 },
    );
    expect((await send(people.agent101, 'GET', '/cti/queues')).statusCode).toBe(403);
    // T-582: system_admin holds no `cti.call.view` but configures queues tenant-wide.
    const admin = await send(people.admin, 'GET', '/cti/queues');
    expect(admin.statusCode).toBe(200);
    const items = admin.json<{ items: { name: string; skill: string }[] }>().items;
    expect(items).toEqual([expect.objectContaining({ name: 'support', skill: 'billing' })]);
    expect((await send(people.nobody, 'GET', '/cti/queues')).statusCode).toBe(403);
  });

  it('dials a scheduled call once, within 60 s of its time', async () => {
    const before = await invites(pbx, '101');
    const at = new Date(Date.now() + 4_000);
    const body = { to: '09121234567', at: at.toISOString() };
    const reply = await send(people.agent101, 'POST', '/cti/calls/scheduled', body);
    expect(reply.statusCode).toBe(202);
    const id = reply.json<{ id: string }>().id;
    const sent = await vi.waitFor(
      async () => {
        const { rows } = await pool.query<{ status: string; dialed_at: Date }>(
          'SELECT status, dialed_at FROM call.dial_request WHERE id = $1',
          [id],
        );
        expect(rows[0]?.status).toBe('sent');
        return rows[0] as { dialed_at: Date };
      },
      { timeout: 30_000, interval: 200 },
    );
    const late = sent.dialed_at.getTime() - at.getTime();
    expect(late).toBeGreaterThanOrEqual(0);
    expect(late).toBeLessThan(60_000);
    await vi.waitFor(async () => expect(await invites(pbx, '101')).toBe(before + 1), {
      timeout: 15_000,
    });
    await new Promise((done) => setTimeout(done, 3_000)); // a second dial would ring again
    expect(await invites(pbx, '101')).toBe(before + 1);
  });

  it('answers PBX_CAPABILITY_MISSING for a driver without queue member control', async () => {
    const queue = { connection_id: ids.idle, name: 'support', skill: 'billing' };
    expect((await send(people.admin, 'PUT', '/cti/queues', queue)).statusCode).toBe(200);
    const real = runtimes[0]?.driver(ids.connection) as PbxDriver;
    const limited: PbxDriver = { ...real, queueMembers: undefined };
    await syncQueues(pool, new Map([[ids.idle, limited]]));
    expect(await queueRow(ids.idle)).toMatchObject({
      sync_status: 'failed',
      error: 'PBX_CAPABILITY_MISSING',
    });
  });
});
