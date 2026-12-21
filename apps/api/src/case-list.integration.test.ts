// @integration — T-550 on a migrated Lavin DB with the real permission matrix: `GET /cases` holds
// only the caller's scope (an agent their own cases, a supervisor their team's, another team's
// supervisor only theirs), pages newest first with a cursor and filters by status; a role without
// support.case.view gets 403 and a forged cursor 400. The `sla.due` job keeps the due instant it
// computes on the case, and the case API returns it. T-588: a case holding a contact's Corteza ref
// gives that contact's Lavin id as `contact_id`; no ref or a ref that is not a record id gives null.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAccess, parseMatrix, seedMatrix } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
  type TestPerson,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { slaDueHandler, supportRoutes } from './modules/support/index.ts';
import { seedOrganization } from './test-support/slice.ts';

disableRyukOnWindows();
const issuer = await createTestIssuer();
const tenant = randomUUID();
let database: LavinDatabase;
let pool: pg.Pool;
let app: FastifyInstance;
let org: Awaited<ReturnType<typeof seedOrganization>>;
let brandLead: TestPerson; // support supervisor of the brand team
const cases: Record<'a1' | 'a2' | 'a3' | 'other' | 'brand', string> = {
  a1: '',
  a2: '',
  a3: '',
  other: '',
  brand: '',
};

type Item = { id: string; sla_due_at: string | null };
type Body = Record<string, unknown> & { items?: Item[]; next_cursor?: string | null };

const call = async (who: TestPerson, method: 'GET' | 'POST', url: string, payload?: object) => {
  const response = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: who.headers,
    ...(payload ? { payload } : {}),
  });
  return { status: response.statusCode, body: response.json() as Body };
};

const ids = (body: Body) => (body.items ?? []).map((item) => item.id);

async function open(who: TestPerson, title: string) {
  const created = await call(who, 'POST', '/cases', { title, source: 'phone' });
  expect(created.status).toBe(201);
  return String(created.body['id']);
}

beforeAll(async () => {
  database = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool({ ...database.app, max: 6 });
  org = await seedOrganization(pool, issuer, tenant);
  brandLead = await createPerson(pool, issuer, {
    tenantId: tenant,
    role: 'support_supervisor',
    teams: [org.teams.brand],
    businessUnitId: org.teams.unit,
  });
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [supportRoutes({ pool, audit })],
  });
  const { agent, otherAgent } = org.people;
  cases.a1 = await open(agent, 'پرونده ۱');
  cases.a2 = await open(agent, 'پرونده ۲');
  cases.a3 = await open(agent, 'پرونده ۳');
  cases.other = await open(otherAgent, 'پرونده همکار');
  cases.brand = await open(brandLead, 'پرونده تیم برند');
}, 600_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await database?.container.stop();
});

describe('GET /cases (T-550)', () => {
  it('lists only the agent’s own cases, newest first, page by page', async () => {
    const first = await call(org.people.agent, 'GET', '/cases?limit=2');
    expect(first.status).toBe(200);
    expect(ids(first.body)).toEqual([cases.a3, cases.a2]);
    const cursor = encodeURIComponent(String(first.body.next_cursor));
    const second = await call(org.people.agent, 'GET', `/cases?limit=2&cursor=${cursor}`);
    expect(ids(second.body)).toEqual([cases.a1]);
    expect(second.body.next_cursor).toBeNull();
  });

  it("gives a supervisor the team's cases and never another team's", async () => {
    const team = await call(org.people.supervisor, 'GET', '/cases');
    expect(new Set(ids(team.body))).toEqual(new Set([cases.a1, cases.a2, cases.a3, cases.other]));
    expect(ids((await call(brandLead, 'GET', '/cases')).body)).toEqual([cases.brand]);
  });

  it('filters by status; refuses a forged cursor and a role without the permission', async () => {
    const read = await call(org.people.agent, 'GET', `/cases/${cases.a1}`);
    const closed = await call(org.people.agent, 'POST', `/cases/${cases.a1}/close`, {
      expected_version: read.body['version'],
      resolution: 'پاسخ داده شد',
    });
    expect(closed.status).toBe(200);
    const done = await call(org.people.agent, 'GET', '/cases?status=closed');
    expect(ids(done.body)).toEqual([cases.a1]);
    expect(ids((await call(org.people.agent, 'GET', '/cases?status=new')).body)).toEqual([
      cases.a3,
      cases.a2,
    ]);
    expect((await call(org.people.agent, 'GET', '/cases?cursor=forged')).status).toBe(400);
    expect((await call(org.people.brand, 'GET', '/cases')).status).toBe(403);
  });

  it('keeps the SLA due instant of the `sla.due` job on the case', async () => {
    const handler = slaDueHandler({ db: pool, tenantId: tenant });
    const variables = { slaDuration: 'PT2H', lavinRelatedType: 'case', lavinRelatedId: cases.a2 };
    const { slaDueAt } = await handler({ variables });
    const one = await call(org.people.agent, 'GET', `/cases/${cases.a2}`);
    expect(one.body['sla_due_at']).toBe(slaDueAt);
    const listed = (await call(org.people.agent, 'GET', '/cases')).body.items ?? [];
    const due = Object.fromEntries(listed.map((item) => [item.id, item.sla_due_at]));
    expect(due).toMatchObject({ [cases.a2]: slaDueAt, [cases.a3]: null });
  });

  it("gives the Lavin id of the case's contact (T-588)", async () => {
    const contactOf = async (crmContactId: string) => {
      const body = { title: 'تماس مشتری', source: 'phone', crm_contact_id: crmContactId };
      const created = await call(org.people.agent, 'POST', '/cases', body);
      expect(created.status).toBe(201);
      const id = String(created.body['id']);
      const read = await call(org.people.agent, 'GET', `/cases/${id}`);
      const listed = (await call(org.people.agent, 'GET', '/cases')).body.items ?? [];
      const item = listed.find((entry) => entry.id === id) as Record<string, unknown> | undefined;
      return [read.body['contact_id'], item?.['contact_id']];
    };
    const lavinId = recordAggregateId(tenant, 'contact', '123456789');
    expect(await contactOf('123456789')).toEqual([lavinId, lavinId]);
    expect(await contactOf('not-a-record')).toEqual([null, null]);
    const plain = await call(org.people.agent, 'GET', `/cases/${cases.a2}`);
    expect(plain.body).toMatchObject({ crm_contact_id: null, contact_id: null });
  });
});
