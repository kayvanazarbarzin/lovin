// @integration — T-330 sales and marketing dashboard on a migrated DB with the real matrix. Seed
// (test-support/dashboard.ts), period January 2027: leads 101–102 (team A1, agent A1), 103 (team
// A2), 104 (unit B), 105 (December, outside); deals 301 won / 302 lost / 303 open (team A1), 304
// won (team A2), 305 won (unit B); 301 left `new` after 2 days and 304 after 4; overdue open tasks
// on teams A1 and A2. A team-scoped manager sees only team A1's totals; the analyst sees unit A
// without money or any customer's name, phone or e-mail (no `crm.lead.export`); unit B sees only
// unit B; roles without `analytics.dashboard.view` get 403.
import { loadAccess } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import { createTestIssuer, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { analyticsRoutes } from './modules/analytics/index.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { refreshSalesAnalytics } from './modules/crm/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';
import { ids, people, seedDashboard, tenant } from './test-support/dashboard.ts';

disableRyukOnWindows();
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let close: () => Promise<void>;
type Json = Record<string, unknown>;
type Body = Json & { kpis: Json; items: Json[]; win_loss: Json };
const PERIOD = 'from=2027-01-01T00:00:00Z&to=2027-02-01T00:00:00Z';

beforeAll(async () => {
  const started = await startMigratedDatabase(4);
  pool = started.pool;
  const issuer = await createTestIssuer();
  await seedDashboard(pool, issuer);
  await refreshSalesAnalytics(pool);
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
    modules: [analyticsRoutes({ pool, audit })],
  });
  close = async () => {
    await app.close();
    await pool.end();
    await started.database.container.stop();
  };
}, 300_000);

afterAll(async () => {
  await close?.();
});

async function get(who: TestPerson, path: '' | '/leads' | '/deals', query = '') {
  const reply = await app.inject({
    method: 'GET',
    url: `/api/v1/reports/dashboard${path}?${PERIOD}${query}`,
    headers: who.headers,
  });
  return { status: reply.statusCode, body: reply.json() as Body };
}

const dealId = (id: string) => recordAggregateId(tenant, 'deal', id);
const PERSONAL = ['full_name', 'phone', 'email', 'company_name'];

describe('dashboard figures follow the caller scope', () => {
  it('a team-scoped manager sees only their team totals', async () => {
    const { status, body } = await get(people.managerA1, '');
    expect(status).toBe(200);
    expect(body.kpis).toEqual({
      leads: 2,
      converted: 1,
      conversion_rate: 0.5,
      open_deals: 1,
      won_deals: 1,
      lost_deals: 1,
      win_rate: 0.5,
      won_amount: 5_000_000,
      overdue_tasks: 1,
    });
    expect(body['sources']).toEqual(
      expect.arrayContaining([
        { channel: 'bale', leads: 1, converted: 1 },
        { channel: 'form', leads: 1, converted: 0 },
      ]),
    );
    expect(body['campaigns']).toEqual([
      { campaign_id: ids.nowruz, name: 'نوروز', leads: 1, converted: 1 },
    ]);
    expect(body['stage_velocity']).toEqual([
      { pipeline_key: 'b2b', stage: 'new', name: 'جدید', stays: 1, average_days: 2 },
    ]);
    expect(body.win_loss).toEqual({
      won: 1,
      lost: 1,
      win_rate: 0.5,
      reasons: [{ reason: 'قیمت', deals: 1 }],
    });
    expect(body['agents']).toEqual([
      expect.objectContaining({
        user_id: people.agentA1.id,
        leads: 2,
        converted: 1,
        open_deals: 1,
        won_deals: 1,
        overdue_tasks: 1,
      }),
    ]);
    expect((body['options'] as { teams: Json[] }).teams).toEqual([
      { id: ids.teamA1, name: 'تیم الف۱' },
    ]);
  });

  it('a team filter outside the manager scope adds nothing (cross-team)', async () => {
    const { body } = await get(people.managerA1, '', `&team_id=${ids.teamA2}`);
    expect(body.kpis).toMatchObject({ leads: 0, won_deals: 0, overdue_tasks: 0 });
    const leads = await get(people.managerA1, '/leads', `&team_id=${ids.teamA2}`);
    expect(leads.body.items).toEqual([]);
  });

  it('the super admin sees the whole tenant', async () => {
    const { body } = await get(people.admin, '');
    expect(body.kpis).toMatchObject({
      leads: 4,
      converted: 1,
      won_deals: 3,
      lost_deals: 1,
      open_deals: 1,
      won_amount: 13_000_000,
      overdue_tasks: 2,
    });
    expect(body['stage_velocity']).toEqual([
      { pipeline_key: 'b2b', stage: 'new', name: 'جدید', stays: 2, average_days: 3 },
    ]);
  });

  it('unit B sees only unit B (cross-unit)', async () => {
    const { body } = await get(people.marketingB, '');
    expect(body.kpis).toMatchObject({ leads: 1, won_deals: 1, won_amount: 1_000_000 });
    const leads = await get(people.marketingB, '/leads');
    expect(leads.body.items).toEqual([expect.objectContaining({ phone: '+989120000004' })]);
  });
});

describe('the analyst sees no money and no personal data', () => {
  it('dashboard: unit totals without amounts', async () => {
    const { status, body } = await get(people.analystA, '');
    expect(status).toBe(200);
    expect(body.kpis).toMatchObject({ leads: 3, won_deals: 2, lost_deals: 1, overdue_tasks: 2 });
    expect(body.kpis).not.toHaveProperty('won_amount');
    // Loss reasons are not money: like the win/loss report they follow only the field policy.
    expect(body.win_loss).toMatchObject({ reasons: [{ reason: 'قیمت', deals: 1 }] });
    const text = JSON.stringify(body);
    for (const value of ['+98912', 'ali@example.com', 'علی رضایی', 'شرکت الف']) {
      expect(text).not.toContain(value);
    }
  });

  it('lead drilldown: rows without name, phone, e-mail or company', async () => {
    const { status, body } = await get(people.analystA, '/leads');
    expect(status).toBe(200);
    expect(body.items).toHaveLength(3);
    for (const item of body.items) {
      for (const field of PERSONAL) expect(item).not.toHaveProperty(field);
    }
    expect(JSON.stringify(body)).not.toContain('+98912');
  });

  it('deal drilldown: won deals without amounts', async () => {
    const { body } = await get(people.analystA, '/deals', '&outcome=won');
    expect(body.items.map((item) => item['id']).sort()).toEqual(
      [dealId('301'), dealId('304')].sort(),
    );
    for (const item of body.items) expect(item).not.toHaveProperty('amount');
  });
});

describe('drilldowns for the manager', () => {
  it('leads carry personal data under crm.lead.export and honour the status filter', async () => {
    const { body } = await get(people.managerA1, '/leads');
    expect(body.items).toHaveLength(2);
    const { body: converted } = await get(people.managerA1, '/leads', '&status=converted');
    expect(converted.items).toEqual([
      expect.objectContaining({
        status: 'converted',
        channel: 'bale',
        full_name: 'علی رضایی',
        phone: '+989120000001',
        email: 'ali@example.com',
        owner_id: people.agentA1.id,
      }),
    ]);
  });

  it('deals show the amount in the financial scope and filter by owner', async () => {
    const { body } = await get(people.managerA1, '/deals', '&outcome=won');
    expect(body.items).toEqual([
      expect.objectContaining({ id: dealId('301'), outcome: 'won', amount: 5_000_000 }),
    ]);
    const owned = await get(people.managerA1, '/deals', `&owner_id=${people.agentA1.id}`);
    expect(owned.body.items).toHaveLength(3);
    expect(owned.body.truncated).toBe(false);
  });
});

describe('access and input', () => {
  it('roles without analytics.dashboard.view get 403', async () => {
    for (const who of [people.creatorA, people.agentA1]) {
      for (const path of ['', '/leads', '/deals'] as const) {
        expect((await get(who, path)).status).toBe(403);
      }
    }
  });

  it('a period that ends before it starts is rejected', async () => {
    const reply = await app.inject({
      method: 'GET',
      url: '/api/v1/reports/dashboard?from=2027-02-01T00:00:00Z&to=2027-01-01T00:00:00Z',
      headers: people.admin.headers,
    });
    expect(reply.statusCode).toBe(400);
  });
});
