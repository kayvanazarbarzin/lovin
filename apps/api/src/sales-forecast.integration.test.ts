// @integration — T-504 sales forecast on real Corteza, behind `feature.sales.forecast`. Fixture of
// the current Jalali month (Tehran), pipeline new 10% → proposal 60% → won / lost; team A's deals:
//   D1 1,000,000 proposal commit (closes today)   → weighted 600,000, commit 1,000,000
//   D2 2,000,000 new best case (set by PATCH)      → weighted 200,000, best case 2,000,000
//   D3   500,000 new, no category, no close day   → weighted  50,000, pipeline 500,000
//   D4 3,000,000 won now                          → closed-won 3,000,000
//   D5 4,000,000 omitted · D6 7,000,000 closes in 2030 · D7 9,000,000 lost → not counted
// so team A: weighted 850,000, closed-won 3,000,000 of a 6,000,000 quota = 50 %. Team B has one
// won deal of 8,000,000 that team A's manager never sees. The snapshot job run twice keeps one
// row per owner and week; the forecast exports as CSV through the report export job.
import { syncEntity } from '@lavin/crm-adapter';
import { jalaliOf } from '@lavin/i18n';
import { PIPELINES_KEY } from '@lavin/settings';
import { createPerson, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, describe, expect, it } from 'vitest';
import { analyticsRoutes, exportPendingReports } from './modules/analytics/index.ts';
import { weekStart } from './modules/sales/forecast-snapshot.ts';
import { quotaRoutes, takeForecastSnapshots } from './modules/sales/index.ts';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi(({ pool, audit }) => [
  quotaRoutes({ pool, audit }),
  analyticsRoutes({ pool, audit }),
]);
const { call, denied, issuer, people, pool, projection, tenant, teamA } = api;
afterAll(() => api.stop(), 120_000);

const TEHRAN = 'Asia/Tehran';
const now = jalaliOf(new Date(), TEHRAN);
const PERIOD = { kind: 'month', year: now.year, number: now.month };
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: TEHRAN }).format(new Date());
const period = `kind=month&year=${now.year}&number=${now.month}`;
const forecast = (who: TestPerson, by: string) =>
  call(who, `GET /sales/forecast?${period}&by=${by}`);

async function publishPipeline() {
  const operator = await createPerson(pool, issuer, { tenantId: tenant, role: 'super_admin' });
  const approver = await createPerson(pool, issuer, { tenantId: tenant, role: 'security_admin' });
  const path = '/admin/settings/' + PIPELINES_KEY;
  const stages = [
    { id: 'new', name: 'جدید', probability: 10 },
    { id: 'proposal', name: 'پیشنهاد', probability: 60 },
    { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
    { id: 'lost', name: 'ناموفق', probability: 0, outcome: 'lost' },
  ];
  const transitions = { new: ['proposal', 'won', 'lost'], proposal: ['won', 'lost'] };
  const value = { pipelines: [{ key: 'b2b', name: { fa: 'سازمانی' }, stages, transitions }] };
  const proposed = await call(operator, `PUT ${path}`, { value }, { 'if-match': '0' });
  const version = Number(proposed.body['version']);
  expect((await call(approver, `POST ${path}/approve`, { version })).status).toBe(200);
}

async function deal(who: TestPerson, amount: number, extra: Json = {}, stage?: string) {
  const body = { title: `معامله ${amount}`, pipeline_key: 'b2b', amount, ...extra };
  const made = await call(who, 'POST /deals', body);
  expect(made.status).toBe(201);
  if (!stage) return made.body;
  const move = { target_stage_id: stage, expected_version: made.body['version'] };
  if (stage === 'lost') Object.assign(move, { lost_reason: 'قیمت' });
  const moved = await call(who, `POST /deals/${made.body['id'] as string}/transitions`, move);
  expect(moved.status).toBe(200);
  return moved.body;
}

const TEAM_A = {
  owner_type: 'team',
  owner_id: teamA,
  owner_name: 'تیم الف',
  deals: 4,
  closed_won: 3_000_000,
  weighted: 850_000,
  commit: 1_000_000,
  best_case: 2_000_000,
  pipeline: 500_000,
};
const ids: Record<string, string> = {};

describe('T-504 sales forecast', () => {
  it('stays off (404) until the tenant turns the flag on', async () => {
    const off = await forecast(people.managerA, 'team');
    expect([off.status, off.body['code']]).toEqual([404, 'FEATURE_DISABLED']);
    const body = { report: 'forecast', forecast: { ...PERIOD, by: 'team' } };
    const csv = await call(people.managerA, 'POST /reports/dashboard/exports', body);
    expect([csv.status, csv.body['code']]).toEqual([404, 'FEATURE_DISABLED']);
    const admin = await createPerson(pool, issuer, { tenantId: tenant, role: 'system_admin' });
    const flag = 'PUT /admin/settings/feature.sales.forecast';
    expect((await call(admin, flag, { value: true }, { 'if-match': '"0"' })).status).toBe(200);
    await publishPipeline();
  });

  it('weighted, commit, best case, pipeline and attainment equal the hand-computed fixture', async () => {
    const account = await call(people.managerA, 'POST /accounts', { name: 'مشتری ویژه' });
    const group = await call(people.managerA, 'POST /customer-groups', {
      key: 'vip',
      name: 'ویژه',
      kind: 'manual',
    });
    ids['group'] = group.body['id'] as string;
    const include = `PUT /customer-groups/${ids['group']}/members/${account.body['id'] as string}`;
    expect((await call(people.managerA, include, { manual: 'include' })).status).toBe(200);
    const territory = { name: 'قلمرو ویژه', group_ids: [ids['group']] };
    const made = await call(people.managerA, 'POST /sales/territories', territory);
    ids['territory'] = made.body['id'] as string;
    const d1 = {
      forecast_category: 'commit',
      expected_close: TODAY,
      account_id: account.body['id'],
    };
    ids['d1'] = (await deal(people.managerA, 1_000_000, d1, 'proposal'))['id'] as string;
    const d2 = await deal(people.managerA, 2_000_000, { forecast_category: 'pipeline' });
    const edited = await call(
      people.managerA,
      `PATCH /deals/${d2['id'] as string}`,
      { forecast_category: 'best_case', expected_close: TODAY },
      { 'if-match': `"${d2['version'] as number}"` },
    );
    expect([edited.status, edited.body['forecast_category']]).toEqual([200, 'best_case']);
    ids['d2'] = d2['id'] as string;
    ids['d3'] = (await deal(people.managerA, 500_000))['id'] as string;
    ids['d4'] = (await deal(people.managerA, 3_000_000, {}, 'won'))['id'] as string;
    await deal(people.managerA, 4_000_000, { forecast_category: 'omitted', expected_close: TODAY });
    await deal(people.managerA, 7_000_000, {
      forecast_category: 'commit',
      expected_close: '2030-01-01',
    });
    await deal(people.managerA, 9_000_000, {}, 'lost');
    await deal(people.managerB, 8_000_000, {}, 'won');
    await syncEntity(projection, 'deal', true);
    const quota = await call(people.managerA, 'POST /sales/quotas', {
      owner_type: 'team',
      owner_id: teamA,
      period: PERIOD,
      target_amount: 6_000_000,
    });
    expect(quota.status).toBe(201);

    const byTeam = await forecast(people.managerA, 'team');
    expect(byTeam.status).toBe(200);
    expect(byTeam.body['items']).toEqual([
      {
        ...TEAM_A,
        quota: { id: quota.body['id'], target_amount: 6_000_000, currency: 'IRR' },
        attainment: 50,
      },
    ]);
    const byUser = await forecast(people.managerA, 'user');
    expect(byUser.body['items']).toEqual([
      {
        ...TEAM_A,
        owner_type: 'user',
        owner_id: people.managerA.id,
        owner_name: expect.any(String),
        quota: null,
        attainment: null,
      },
    ]);
  });

  it("team scope hides other teams' deals; the drilldown follows crm.deal.view", async () => {
    const teamB = (await forecast(people.managerB, 'team')).body['items'] as Json[];
    expect(teamB.map((row) => [row['owner_id'], row['closed_won'], row['deals']])).toEqual([
      [api.teamB, 8_000_000, 1],
    ]);
    for (const by of ['group', 'territory']) {
      const rows = (await forecast(people.managerA, by)).body['items'] as Json[];
      const figures = rows.map((row) => [row['owner_id'], row['deals'], row['weighted']]);
      expect(figures).toEqual([[ids[by], 1, 600_000]]);
    }
    const agent = await forecast(people.agentA, 'team');
    expect([agent.status, agent.body['code']]).toEqual([403, 'AUTHZ_DENIED']);
    expect(await denied(people.agentA, 'sales.quota.view')).toBe(1);

    const drill = `GET /sales/forecast/deals?${period}&owner_type=team&owner_id=${teamA}`;
    const mine = await call(people.managerA, drill);
    const items = mine.body['items'] as Json[];
    expect(items.map((item) => item['id'])).toEqual([ids['d4'], ids['d2'], ids['d1'], ids['d3']]);
    expect(items[2]).toMatchObject({
      status: 'open',
      category: 'commit',
      probability: 60,
      weighted: 600_000,
    });
    expect((await call(people.managerB, drill)).body['items']).toEqual([]);
  });

  it('the snapshot job run twice keeps one row per owner and week', async () => {
    await takeForecastSnapshots(pool);
    await takeForecastSnapshots(pool);
    const { rows } = await pool.query(
      `SELECT owner_type, owner_id, to_char(week_start, 'YYYY-MM-DD') AS week_start,
              closed_won::float8 AS closed_won, weighted::float8 AS weighted
         FROM sale.forecast_snapshot WHERE tenant_id = $1`,
      [tenant],
    );
    const week = weekStart(new Date(), TEHRAN);
    expect(rows).toEqual([
      {
        owner_type: 'team',
        owner_id: teamA,
        week_start: week,
        closed_won: 3_000_000,
        weighted: 850_000,
      },
    ]);
    const trend = `GET /sales/forecast/trend?owner_type=team&owner_id=${teamA}`;
    const points = (await call(people.managerA, trend)).body['items'] as Json[];
    expect(points.map((point) => [point['week_start'], point['commit']])).toEqual([
      [week, 1_000_000],
    ]);
    expect((await call(people.managerB, trend)).body['items']).toEqual([]);
  });

  it('exports the forecast as CSV through the report export job', async () => {
    const lacking = await call(people.managerA, 'POST /reports/dashboard/exports', {
      report: 'forecast',
    });
    expect(lacking.status).toBe(400);
    const body = { report: 'forecast', forecast: { ...PERIOD, by: 'team' } };
    const queued = await call(people.managerA, 'POST /reports/dashboard/exports', body);
    expect(queued.status).toBe(202);
    const files = new Map<string, Buffer>();
    const store = {
      put: async (key: string, content: Buffer) => void files.set(key, content),
      remove: async (key: string) => void files.delete(key),
    };
    expect(await exportPendingReports({ pool, tenantId: tenant, store })).toBe(true);
    const lines = [...files.values()][0]?.toString('utf8').trimEnd().split('\r\n') ?? [];
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe('تیم الف,6000000 IRR,3000000,50,850000,1000000,2000000,500000,4');
    const { rows } = await pool.query<{ changes: Json }>(
      "SELECT changes FROM logs.audit_event WHERE action = 'analytics.data.export' AND entity_id = $1",
      [queued.body['id']],
    );
    expect(rows[0]?.changes).toMatchObject({
      report: 'forecast',
      row_count: 1,
      filter: { forecast: { ...PERIOD, by: 'team' } },
    });
  });
});
