// T-591: a person lists and cancels only the scheduled calls they booked. Booked through
// POST /cti/calls/scheduled (no PBX: the rows stay `requested`, nothing dials them here); the
// cti-gateway's claim is stood in for by setting `dialing` in SQL.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import { isFeatureEnabled } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  type TestPerson,
} from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { ctiRoutes } from './modules/cti/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const contact = randomUUID();
let pool: pg.Pool;
let stopDatabase: () => Promise<void>;
let app: Awaited<ReturnType<typeof buildApp>>;
const people: Record<'admin' | 'agent' | 'other' | 'viewer', TestPerson> = {} as never;

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'sched', 'زمان')", [
    tenant,
  ]);
  const person = (role: string) => createPerson(pool, issuer, { tenantId: tenant, role });
  people.admin = await person('system_admin');
  people.agent = await person('cti_operator');
  people.other = await person('cti_operator');
  people.viewer = await person('viewer');
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.cti.queues', $1, 'prod', 'true', 1, 'active', $2)`,
    [tenant, people.admin.id],
  );
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port, status)
     VALUES ($1, 'PBX', 'pbx.example', 5038, 'disconnected') RETURNING id`,
    [tenant],
  );
  for (const [who, extension] of [
    [people.agent, '101'],
    [people.other, '102'],
  ] as const) {
    await pool.query(
      'INSERT INTO call.agent_extension (tenant_id, connection_id, extension, user_id) VALUES ($1, $2, $3, $4)',
      [tenant, rows[0]?.id, extension, who.id],
    );
  }
}

beforeAll(async () => {
  const started = await startMigratedDatabase(6);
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
}, 900_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await stopDatabase?.();
});

const send = (who: TestPerson, method: 'GET' | 'POST', url: string, payload?: object) =>
  app.inject({
    method,
    url: `/api/v1${url}`,
    headers: who.headers,
    ...(payload ? { payload } : {}),
  });

const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

async function book(who: TestPerson, to: string, hours: number, related = {}) {
  const reply = await send(who, 'POST', '/cti/calls/scheduled', {
    to,
    at: inHours(hours),
    ...related,
  });
  expect(reply.statusCode).toBe(202);
  return reply.json<{ id: string }>().id;
}

const list = async (who: TestPerson, query = '') =>
  (await send(who, 'GET', `/cti/calls/scheduled${query}`)).json<{
    items: { id: string; number: string; status: string; related_id: string | null }[];
  }>().items;

const status = async (id: string) =>
  (await pool.query<{ status: string }>('SELECT status FROM call.dial_request WHERE id = $1', [id]))
    .rows[0]?.status;

describe('T-591 scheduled calls: list and cancel', () => {
  it('lists only the calls the caller booked, soonest first, and those of one record', async () => {
    const later = await book(people.agent, '09121111111', 48);
    const sooner = await book(people.agent, '09122222222', 2, {
      related_type: 'contact',
      related_id: contact,
    });
    const theirs = await book(people.other, '09123333333', 3);
    await pool.query(
      "INSERT INTO call.dial_request (tenant_id, requested_by, idempotency_key, connection_id, extension, number, due_at, status) SELECT tenant_id, requested_by, 'old', connection_id, extension, '09124444444', now() - interval '8 days', 'sent' FROM call.dial_request WHERE id = $1",
      [later],
    );

    expect((await list(people.agent)).map((call) => call.id)).toEqual([sooner, later]);
    const forContact = await list(people.agent, `?related_type=contact&related_id=${contact}`);
    expect(forContact.map((call) => [call.id, call.number])).toEqual([[sooner, '09122222222']]);
    expect((await list(people.other)).map((call) => call.id)).toEqual([theirs]);
    const halfFilter = await send(people.agent, 'GET', '/cti/calls/scheduled?related_type=contact');
    expect(halfFilter.statusCode).toBe(400);
  });

  it('cancels a waiting call of the caller once, with an audit row, and nothing else', async () => {
    const mine = await book(people.agent, '09125555555', 5);
    const theirs = await book(people.other, '09126666666', 5);

    const cancelled = await send(people.agent, 'POST', `/cti/calls/scheduled/${mine}/cancel`);
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json()).toMatchObject({ id: mine, status: 'cancelled' });
    const { rows } = await pool.query(
      "SELECT outcome, changes FROM logs.audit_event WHERE entity_type = 'cti.dial_request' AND entity_id = $1 AND changes ? 'status'",
      [mine],
    );
    expect(rows).toEqual([{ outcome: 'success', changes: { status: 'cancelled' } }]);
    const again = await send(people.agent, 'POST', `/cti/calls/scheduled/${mine}/cancel`);
    expect([again.statusCode, again.json().code]).toEqual([409, 'INVALID_TRANSITION']);

    const notMine = await send(people.agent, 'POST', `/cti/calls/scheduled/${theirs}/cancel`);
    expect(notMine.statusCode).toBe(404);
    expect(await status(theirs)).toBe('requested');
    const unknown = await send(people.agent, 'POST', `/cti/calls/scheduled/${randomUUID()}/cancel`);
    expect(unknown.statusCode).toBe(404);
  });

  it('refuses a call the gateway already took, and a click-to-call without a time', async () => {
    const taken = await book(people.agent, '09127777777', 1);
    await pool.query("UPDATE call.dial_request SET status = 'dialing' WHERE id = $1", [taken]);
    const late = await send(people.agent, 'POST', `/cti/calls/scheduled/${taken}/cancel`);
    expect(late.statusCode).toBe(409);
    expect(await status(taken)).toBe('dialing');

    const dial = await send(people.agent, 'POST', '/cti/calls/dial', { to: '09128888888' });
    const now = dial.json<{ id: string }>().id;
    expect(
      (await send(people.agent, 'POST', `/cti/calls/scheduled/${now}/cancel`)).statusCode,
    ).toBe(404);
  });

  it('refuses both routes without cti.call.dial', async () => {
    expect((await send(people.viewer, 'GET', '/cti/calls/scheduled')).statusCode).toBe(403);
    const someone = await book(people.agent, '09129999999', 6);
    const cancel = await send(people.viewer, 'POST', `/cti/calls/scheduled/${someone}/cancel`);
    expect(cancel.statusCode).toBe(403);
    expect(await status(someone)).toBe('requested');
  });
});
