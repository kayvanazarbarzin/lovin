// @integration — T-521 on the Asterisk 20 test PBX with a CTI runtime, a migrated DB and the API
// with `feature.cti.monitor` on. A caller talks to agent 101, is sent to the survey IVR and presses
// 4: the score is stored once on the call and, the call being linked to a case, once on the case.
// A supervisor of team A who also holds the role `call_monitor` starts listen on a team-A call: the
// request is audited, the agent notified and the supervisor's phone 103 rings for ChanSpy; a team-B
// call, a supervisor without that role or an administrator who has it → 403.
import { randomBytes, randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { startCtiRuntime } from '@lavin/cti-gateway';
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
import { callSurvey, ctiRoutes } from './modules/cti/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';
import {
  answeringPhone,
  invites,
  ringingPhone,
  startTestPbx,
  surveyedCall,
  type TestPbx,
} from './test-support/pbx.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const kek = kekFromBytes(randomBytes(32));
let pool: pg.Pool;
let stopDatabase: () => Promise<void>;
let pbx: TestPbx;
let app: Awaited<ReturnType<typeof buildApp>>;
let runtime: ReturnType<typeof startCtiRuntime>;
const ids = { connection: '', unit: '', teamA: '', teamB: '' };
type Who = 'supervisor' | 'plain' | 'admin' | 'agentA' | 'agentB';
const people: Record<Who, TestPerson> = {} as never;

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function connection() {
  const secret = async (name: string, username: string, value: string) => {
    await storeSecret(
      pool,
      kek,
      { tenantId: tenant, name },
      JSON.stringify({ username, secret: value }),
    );
    return one('SELECT id FROM conf.secret_ref WHERE tenant_id = $1 AND name = $2', [tenant, name]);
  };
  ids.connection = await one(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port, tls, events_cred_ref,
       control_cred_ref, inbound_contexts, status) VALUES ($1, 'PBX', $2, $3, false, $4, $5,
       '{from-trunk}', 'disconnected') RETURNING id`,
    [
      tenant,
      pbx.pbx.getHost(),
      pbx.pbx.getMappedPort(5038),
      await secret('cti.events', 'lavin-events', pbx.secrets.events),
      await secret('cti.control', 'lavin-control', pbx.secrets.control),
    ],
  );
  for (const [person, extension] of [
    [people.agentA, '101'],
    [people.agentB, '102'],
    [people.supervisor, '103'],
  ] as const) {
    await pool.query(
      'INSERT INTO call.agent_extension (tenant_id, connection_id, extension, user_id) VALUES ($1, $2, $3, $4)',
      [tenant, ids.connection, extension, person.id],
    );
  }
}

/** The template role `call_monitor` (T-627): `cti.supervise.monitor` for the holder's teams. */
async function monitorRole(person: TestPerson) {
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type)
     SELECT $1, 'user', $2, id, 'tenant' FROM auth.role
      WHERE tenant_id IS NULL AND key = 'call_monitor'`,
    [tenant, person.id],
  );
}

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'monitor', 'پایش')", [
    tenant,
  ]);
  ids.unit = await one(
    'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id',
    [tenant, 'واحد'],
  );
  const team = (name: string) =>
    one(
      'INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
      [tenant, ids.unit, name],
    );
  ids.teamA = await team('تیم الف');
  ids.teamB = await team('تیم ب');
  const person = (role: string, teamId: string) =>
    createPerson(pool, issuer, {
      tenantId: tenant,
      role,
      teams: [teamId],
      businessUnitId: ids.unit,
    });
  people.supervisor = await person('support_supervisor', ids.teamA);
  people.plain = await person('support_supervisor', ids.teamA);
  people.agentA = await person('cti_operator', ids.teamA);
  people.agentB = await person('cti_operator', ids.teamB);
  people.admin = await person('super_admin', ids.teamA);
  await monitorRole(people.supervisor);
  await monitorRole(people.admin);
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.cti.monitor', $1, 'prod', 'true', 1, 'active', $2)`,
    [tenant, people.supervisor.id],
  );
  await connection();
}

beforeAll(async () => {
  pbx = await startTestPbx();
  const started = await startMigratedDatabase(10);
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
  await Promise.all([answeringPhone(pbx, '101'), ringingPhone(pbx, '103')]);
  runtime = startCtiRuntime({ pool, kek, pollMs: 300, dialPollMs: 100, onError: () => undefined });
  await vi.waitFor(() => expect(runtime.running()).toHaveLength(1), { timeout: 30_000 });
}, 900_000);

afterAll(async () => {
  await runtime?.stop();
  await app?.close();
  await pool?.end();
  await stopDatabase?.();
  await pbx?.stop();
});

async function deliver(eventType: string, aggregateId: string, times = 2) {
  const { rows } = await pool.query<Record<string, unknown>>(
    'SELECT * FROM evnt.outbox WHERE event_type = $1 AND aggregate_id = $2',
    [eventType, aggregateId],
  );
  expect(rows).toHaveLength(1);
  const row = rows[0] ?? {};
  const event = {
    ...row,
    event_id: row['id'],
    occurred_at: (row['occurred_at'] as Date).toISOString(),
  } as unknown as EventEnvelope;
  for (let attempt = 0; attempt < times; attempt += 1) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await callSurvey()(event, client);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  }
}

/** A live answered call of `agent` on `extension`, as the gateway records it. */
const liveCall = (agent: TestPerson, extension: string) =>
  one(
    `INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, caller_number,
       callee_number, extension, agent_user_id, started_at, answered_at, version)
     VALUES ($1, $2, $3, 'inbound', '+989121234567', '1000', $4, $5, now(), now(), 2)
     RETURNING id`,
    [tenant, ids.connection, randomUUID(), extension, agent.id],
  );

const monitor = (who: TestPerson, callId: string) =>
  app.inject({
    method: 'POST',
    url: `/api/v1/cti/calls/${callId}/monitor`,
    headers: who.headers,
    payload: { mode: 'listen' },
  });

describe('T-521 post-call survey and supervisor monitor', () => {
  it('stores the survey answer once on the call and on its case', async () => {
    const ticket = await one(
      "INSERT INTO care.ticket (tenant_id, title, source) VALUES ($1, 'پرونده', 'phone') RETURNING id",
      [tenant],
    );
    const calling = surveyedCall(pbx, 5_000);
    const callId = await vi.waitFor(
      async () => {
        const { rows } = await pool.query<{ id: string }>(
          "SELECT id FROM call.call WHERE callee_number = '5000'",
        );
        expect(rows[0]).toBeTruthy();
        return String(rows[0]?.id);
      },
      { timeout: 15_000, interval: 100 },
    );
    // The agent links the call to the case while talking.
    await pool.query("UPDATE call.call SET related_type = 'case', related_id = $2 WHERE id = $1", [
      callId,
      ticket,
    ]);
    expect(await calling).toBe(0);
    await vi.waitFor(
      async () => {
        const { rows } = await pool.query('SELECT csat FROM call.call WHERE id = $1', [callId]);
        expect(rows[0]?.csat).toBe(4);
      },
      { timeout: 15_000 },
    );
    await deliver('call.survey.answered.v1', callId);
    const { rows } = await pool.query<{ csat: number; audits: string }>(
      `SELECT t.csat, (SELECT count(*) FROM logs.audit_event a
                        WHERE a.entity_id = t.id::text AND a.action = 'support.case.csat') AS audits
         FROM care.ticket t WHERE t.id = $1`,
      [ticket],
    );
    expect(rows[0]).toEqual({ csat: 4, audits: '1' });
  });

  it('starts listen on a team call; another team or no permission → 403', async () => {
    const teamCall = await liveCall(people.agentA, '101');
    const otherCall = await liveCall(people.agentB, '102');
    const active = await app.inject({
      method: 'GET',
      url: '/api/v1/cti/calls/active',
      headers: people.supervisor.headers,
    });
    expect(active.json<{ items: { id: string }[] }>().items.map((item) => item.id)).toEqual([
      teamCall,
    ]);
    const before = await invites(pbx, '103');
    const started = await monitor(people.supervisor, teamCall);
    expect(started.statusCode).toBe(202);
    const requestId = started.json<{ id: string }>().id;
    await vi.waitFor(
      async () => {
        const { rows } = await pool.query(
          'SELECT status, supervisor_extension, agent_extension FROM call.monitor_request WHERE id = $1',
          [requestId],
        );
        expect(rows[0]).toEqual({
          status: 'sent',
          supervisor_extension: '103',
          agent_extension: '101',
        });
      },
      { timeout: 15_000 },
    );
    await vi.waitFor(async () => expect(await invites(pbx, '103')).toBe(before + 1), {
      timeout: 15_000,
    });
    expect((await monitor(people.supervisor, otherCall)).statusCode).toBe(403);
    expect((await monitor(people.plain, teamCall)).statusCode).toBe(403);
    // An administrator is denied it, whatever else they hold.
    expect((await monitor(people.admin, teamCall)).statusCode).toBe(403);
    const { rows: audits } = await pool.query(
      `SELECT entity_id, outcome FROM logs.audit_event
        WHERE tenant_id = $1 AND action = 'cti.supervise.monitor' AND outcome = 'success'`,
      [tenant],
    );
    expect(audits).toEqual([{ entity_id: teamCall, outcome: 'success' }]);
    const { rows: notices } = await pool.query(
      "SELECT payload FROM evnt.outbox WHERE event_type = 'notification.requested.v1' AND aggregate_id = $1",
      [requestId],
    );
    expect(notices.map((row) => row.payload)).toEqual([
      { to_users: [people.agentA.id], template: 'call.monitored' },
    ]);
  });
});
