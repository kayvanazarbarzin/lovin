// @integration — AT-15 (T-329) campaign ROI with provenance on a migrated DB with the real matrix.
// Seed: campaigns Nowruz and Yalda (unit A) and Bahar (unit B); lead 102 was merged into 103 (so
// person 103 touched Nowruz first, Yalda last); won deals linked by lead_id (301), by the contact's
// phone (302) or e-mail (303), or not at all (304 unit A, 306 unit B); 305 is open. Costs: one
// manual entry and one CSV import. CPL, conversion, revenue and ROI equal the hand-computed values
// under first- and last-touch; leads/deals no campaign can be credited with are the unknown
// bucket; every figure names its source; the analyst (no `analytics.financial.view`) gets no cost
// or revenue fields; a CSV with bad rows → 422 with row errors and nothing saved.
import { loadAccess } from '@lavin/authz';
import { createTestIssuer, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { marketingRoutes } from './modules/marketing/index.ts';
import { startMigratedDatabase } from './test-support/database.ts';
import { ids, people, seedRoi, tenant } from './test-support/roi.ts';

disableRyukOnWindows();
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let close: () => Promise<void>;
type Json = Record<string, unknown>;

beforeAll(async () => {
  const started = await startMigratedDatabase(4);
  pool = started.pool;
  const issuer = await createTestIssuer();
  await seedRoi(pool, issuer);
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
    modules: [marketingRoutes({ pool, audit, webUrl: 'https://crm.example.ir' })],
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

async function send(
  who: TestPerson,
  request: { method: 'GET' | 'POST'; url: string; body?: unknown; csv?: string },
) {
  const reply = await app.inject({
    method: request.method,
    url: '/api/v1' + request.url,
    headers: {
      ...who.headers,
      ...(request.csv !== undefined ? { 'content-type': 'text/csv' } : {}),
    },
    ...(request.csv !== undefined
      ? { payload: request.csv }
      : request.body
        ? { payload: request.body as Json }
        : {}),
  });
  return { status: reply.statusCode, body: reply.json() as Json };
}

const roi = async (who: TestPerson, model = 'first_touch') =>
  send(who, { method: 'GET', url: `/reports/marketing/roi?model=${model}` });
const entryCount = async () =>
  Number(
    (await pool.query('SELECT count(*) FROM mktg.cost_entry WHERE tenant_id = $1', [tenant]))
      .rows[0]?.count,
  );
const byName = (report: Json, name: string) =>
  (report['campaigns'] as Json[]).find((item) => item['name'] === name) as Json;

describe('AT-15 campaign costs', () => {
  it('saves a manual entry and a clean CSV import; a CSV with bad rows saves nothing', async () => {
    const manual = await send(people.managerA, {
      method: 'POST',
      url: `/campaigns/${ids.nowruz}/costs`,
      body: {
        amount: '2000000',
        period_starts_at: '2026-12-31T20:30:00Z',
        period_ends_at: '2027-01-31T20:30:00Z',
        source: 'فاکتور',
      },
    });
    expect(manual.status, JSON.stringify(manual.body)).toBe(201);
    expect(manual.body).toMatchObject({ amount: '2000000.00', currency: 'IRR', method: 'manual' });
    const bad = [
      'campaign_id,amount,period_start,period_end,source',
      `${ids.nowruz},1000000,1405/10/11,1405/11/10,تبلیغات بله`,
      `${ids.yalda},12.345,1405/10/11,1405/11/10,تبلیغات بله`,
      `${ids.bahar},100,1405/10/11,1405/11/10,تبلیغات بله`,
    ].join('\n');
    const refused = await send(people.managerA, {
      method: 'POST',
      url: '/marketing/costs/import',
      csv: bad,
    });
    expect(refused.status).toBe(422);
    expect(refused.body['errors']).toEqual([{ path: '/rows/3/amount', message: 'invalid_amount' }]);
    const unknown = bad.replace('12.345', '500000');
    const second = await send(people.managerA, {
      method: 'POST',
      url: '/marketing/costs/import',
      csv: unknown,
    });
    expect(second.body['errors']).toEqual([
      { path: '/rows/4/campaign_id', message: 'unknown_campaign' },
    ]);
    expect(await entryCount()).toBe(1);
    const good = unknown.split('\n').slice(0, 3).join('\n');
    const imported = await send(people.managerA, {
      method: 'POST',
      url: '/marketing/costs/import',
      csv: good,
    });
    expect(imported).toMatchObject({ status: 201, body: { entries: 2 } });
    expect(await entryCount()).toBe(3);
  });

  it('adds costs only in the edit scope: analyst 403, other unit 404', async () => {
    const body = {
      amount: '1',
      period_starts_at: '2027-01-01T00:00:00Z',
      period_ends_at: '2027-01-02T00:00:00Z',
      source: 'x',
    };
    const url = `/campaigns/${ids.nowruz}/costs`;
    expect((await send(people.analystA, { method: 'POST', url, body })).status).toBe(403);
    expect((await send(people.managerB, { method: 'POST', url, body })).status).toBe(404);
    const other = { ...body, currency: 'USD' };
    const mismatch = await send(people.managerA, { method: 'POST', url, body: other });
    expect(mismatch).toMatchObject({ status: 422, body: { code: 'CURRENCY_MISMATCH' } });
    expect(await entryCount()).toBe(3);
  });

  it('lists costs only with analytics.financial.view', async () => {
    const listed = await send(people.managerA, {
      method: 'GET',
      url: `/campaigns/${ids.nowruz}/costs`,
    });
    expect(
      (listed.body['items'] as Json[]).map((item) => [item['source'], item['amount']]),
    ).toEqual([
      ['فاکتور', '2000000.00'],
      ['تبلیغات بله', '1000000.00'],
    ]);
    expect(
      (await send(people.analystA, { method: 'GET', url: `/campaigns/${ids.nowruz}/costs` }))
        .status,
    ).toBe(403);
    expect(
      (await send(people.managerB, { method: 'GET', url: `/campaigns/${ids.nowruz}/costs` }))
        .status,
    ).toBe(404);
  });
});

describe('AT-15 ROI report', () => {
  it('first-touch (default) equals the hand-computed values, with provenance', async () => {
    const { status, body } = await send(people.managerA, {
      method: 'GET',
      url: '/reports/marketing/roi',
    });
    expect(status).toBe(200);
    expect(body).toMatchObject({ model: 'first_touch', default_model: 'first_touch' });
    expect((body['campaigns'] as Json[]).map((item) => item['name']).sort()).toEqual([
      'نوروز',
      'یلدا',
    ]);
    expect(byName(body, 'نوروز')).toMatchObject({
      leads: { value: 2, source: 'crm' },
      converted: { value: 1, source: 'crm' },
      conversion_rate: { value: 0.5, source: 'computed' },
      cost: {
        value: 3_000_000,
        source: 'cost_entry',
        entries: 2,
        sources: [
          { source: 'تبلیغات بله', amount: 1_000_000 },
          { source: 'فاکتور', amount: 2_000_000 },
        ],
      },
      cost_per_lead: { value: 1_500_000 },
      revenue: {
        value: 8_000_000,
        source: 'crm',
        deals: 2,
        links: { lead_id: 1, contact_match: 1, none: 0 },
      },
      roi: { value: 1.6667 },
    });
    expect(byName(body, 'یلدا')).toMatchObject({
      leads: { value: 1 },
      converted: { value: 1 },
      cost: { value: 500_000 },
      cost_per_lead: { value: 500_000 },
      revenue: { value: 2_000_000, links: { contact_match: 1 } },
      roi: { value: 3 },
    });
    expect(body['unknown']).toMatchObject({
      leads: { value: 2, source: 'crm' },
      converted: { value: 1 },
      revenue: { value: 1_000_000, deals: 1, links: { none: 1 } },
    });
    expectProvenance(body);
  });

  it('last-touch credits the latest campaign', async () => {
    const { body } = await roi(people.managerA, 'last_touch');
    expect(byName(body, 'نوروز')).toMatchObject({
      leads: { value: 1 },
      cost_per_lead: { value: 3_000_000 },
      revenue: { value: 3_000_000 },
      roi: { value: 0 },
    });
    expect(byName(body, 'یلدا')).toMatchObject({
      leads: { value: 2 },
      conversion_rate: { value: 0.5 },
      revenue: { value: 7_000_000 },
      roi: { value: 13 },
    });
  });

  it('the analyst sees counts but no cost or revenue fields', async () => {
    const { status, body } = await roi(people.analystA);
    expect(status).toBe(200);
    for (const item of body['campaigns'] as Json[]) {
      for (const key of ['cost', 'cost_per_lead', 'revenue', 'roi'])
        expect(item).not.toHaveProperty(key);
    }
    expect(byName(body, 'نوروز')).toMatchObject({ leads: { value: 2 }, converted: { value: 1 } });
    expect(body['unknown']).not.toHaveProperty('revenue');
  });

  it('other units see only their campaigns and unknown bucket; no analytics role → 403', async () => {
    const { body } = await roi(people.managerB);
    expect((body['campaigns'] as Json[]).map((item) => item['name'])).toEqual(['بهار']);
    expect(byName(body, 'بهار')).toMatchObject({
      leads: { value: 1 },
      cost: { value: null, entries: 0 },
    });
    expect(body['unknown']).toMatchObject({ leads: { value: 1 }, revenue: { value: 4_000_000 } });
    expect((await roi(people.creatorA)).status).toBe(403);
  });
});

/** Every figure names its source; CRM and cost figures also when they were read. */
function expectProvenance(report: Json) {
  const figures = [...(report['campaigns'] as Json[]), report['unknown'] as Json].flatMap((item) =>
    Object.values(item).filter(
      (value): value is Json => typeof value === 'object' && value !== null,
    ),
  );
  for (const figure of figures) {
    expect(['crm', 'cost_entry', 'computed']).toContain(figure['source']);
    if (figure['source'] === 'computed') expect(figure['formula']).toEqual(expect.any(String));
    else expect(Date.parse(String(figure['as_of']))).toBe(Date.parse(String(report['as_of'])));
  }
}
