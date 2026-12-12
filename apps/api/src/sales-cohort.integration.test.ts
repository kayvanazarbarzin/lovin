// @integration — T-507 lead cohorts (SALE-010) on a migrated DB with the real matrix, behind
// `feature.sales.forecast` (seed: test-support/cohort.ts). Cohort cells equal the hand-computed
// fixture; team scope, the team and territory filters apply; the drilldown lists a cell's leads;
// the CSV export has the same numbers; revenue by campaign reaches the dashboard only with
// `feature.marketing.attribution` on.
import { loadAccess } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import { isFeatureEnabled } from '@lavin/settings';
import { createTestIssuer, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { analyticsRoutes, exportPendingReports } from './modules/analytics/index.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { AZAR, ids, MEHR, people, seedCohorts, tenant } from './test-support/cohort.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
let pool: pg.Pool;
let app: Awaited<ReturnType<typeof buildApp>>;
let close: () => Promise<void>;
type Json = Record<string, unknown>;

beforeAll(async () => {
  const started = await startMigratedDatabase(4);
  pool = started.pool;
  const issuer = await createTestIssuer();
  await seedCohorts(pool, issuer);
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

async function send(who: TestPerson, line: string, body?: Json) {
  const [method, url] = line.split(' ') as ['GET' | 'POST', string];
  const reply = await app.inject({
    method,
    url: '/api/v1' + url,
    headers: who.headers,
    ...(body ? { payload: body } : {}),
  });
  return { status: reply.statusCode, body: reply.json() as Json };
}

const period = `from=${MEHR}&to=${AZAR}`;
const cohorts = async (who: TestPerson, extra = '') =>
  (await send(who, `GET /reports/sales/cohorts?${period}${extra}`)).body['rows'] as Json[];
const cells = (row: Json | undefined, count: number) =>
  ((row?.['cells'] as Json[]) ?? []).slice(0, count);

/** Attribution on, a campaign credited with half of deal 2001 (linear) and all of 2005. */
async function creditCampaign() {
  const one = async (sql: string, values: unknown[]) =>
    String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);
  const owner = people.manager1.id;
  const period = [MEHR, AZAR];
  const workspace = await one(
    `INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, owner_id, starts_at, ends_at)
     VALUES ($1, $2, 'پاییز', $3, $4, $5) RETURNING id`,
    [tenant, ids.unitA, owner, ...period],
  );
  const campaign = await one(
    `INSERT INTO mktg.campaign (tenant_id, business_unit_id, workspace_id, owner_id, name,
       starts_at, ends_at) VALUES ($1, $2, $3, $4, 'پاییز', $5, $6) RETURNING id`,
    [tenant, ids.unitA, workspace, owner, ...period],
  );
  await pool.query(
    `INSERT INTO mktg.attribution_credit (tenant_id, model, deal_record_id, campaign_id, channel,
       credit, share, touches, won_at)
     VALUES ($1, 'linear', '2001', $2, 'bale', 500000, 0.5, 1, now()),
            ($1, 'linear', '2005', $2, 'bale', 4000000, 1, 1, now())`,
    [tenant, campaign],
  );
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
       activated_at) VALUES ('feature.marketing.attribution', $1, 'prod', 'true', 1, 'active',
       $2, now())`,
    [tenant, owner],
  );
  return campaign;
}

describe('T-507 lead cohorts', () => {
  it('give the hand-computed cells for team A1', async () => {
    const [mehr, aban, ...rest] = await cohorts(people.manager1);
    expect(rest).toEqual([]);
    expect(mehr).toMatchObject({
      month: '1405-07',
      leads: 4,
      converted: 3,
      conversion_rate: 0.75,
      revenue: 4_600_000,
    });
    expect(cells(mehr, 3)).toEqual([
      { offset: 0, converted: 1, revenue: 1_000_000 },
      { offset: 1, converted: 0, revenue: 0 },
      { offset: 2, converted: 2, revenue: 3_600_000 },
    ]);
    expect(aban).toMatchObject({ month: '1405-08', leads: 1, converted: 1, revenue: 2_500_000 });
    expect(cells(aban, 2)).toEqual([
      { offset: 0, converted: 1, revenue: 2_000_000 },
      { offset: 1, converted: 0, revenue: 500_000 },
    ]);
  });

  it('applies team scope, the team and territory filters, and hides money', async () => {
    const other = await cohorts(people.manager2);
    expect(other).toMatchObject([{ month: '1405-08', leads: 1, converted: 1, revenue: 4_000_000 }]);
    expect(await cohorts(people.manager1, `&team_id=${ids.teamA2}`)).toEqual([]);
    const territory = await cohorts(people.manager1, `&territory_id=${ids.territory}`);
    expect(territory).toMatchObject([{ month: '1405-07', leads: 1, converted: 1 }]);
    expect(cells(territory[0], 3)[2]).toEqual({ offset: 2, converted: 1, revenue: 3_000_000 });
    const analyst = await cohorts(people.analyst);
    expect(analyst.map((row) => [row['month'], row['leads']])).toEqual([
      ['1405-07', 4],
      ['1405-08', 2],
    ]);
    expect(analyst[0]).not.toHaveProperty('revenue');
    expect(cells(analyst[0], 1)).toEqual([{ offset: 0, converted: 1 }]);
  });

  it('drills into one cell and lists its leads', async () => {
    const cell = await send(
      people.manager1,
      `GET /reports/sales/cohorts/leads?${period}&month=1405-07&offset=2`,
    );
    expect(cell.status).toBe(200);
    const items = cell.body['items'] as Json[];
    expect(items.map((item) => item['id']).sort()).toEqual(
      ['1002', '1003'].map((id) => recordAggregateId(tenant, 'lead', id)).sort(),
    );
    expect(items.every((item) => item['offset'] === 2)).toBe(true);
  });

  it('exports the same numbers as CSV', async () => {
    const body = { report: 'cohort', from: MEHR, to: AZAR };
    const queued = await send(people.manager1, 'POST /reports/dashboard/exports', body);
    expect(queued.status, JSON.stringify(queued.body)).toBe(202);
    const files = new Map<string, Buffer>();
    const store = {
      put: async (key: string, content: Buffer) => void files.set(key, content),
      remove: async (key: string) => void files.delete(key),
    };
    expect(await exportPendingReports({ pool, tenantId: tenant, store })).toBe(true);
    const lines = [...files.values()][0]?.toString('utf8').trimEnd().split('\r\n') ?? [];
    expect(lines).toHaveLength(3);
    const zeros = (count: number) => Array.from({ length: count }, () => '0');
    expect(lines[1]?.split(',')).toEqual([
      '1405-07',
      '4',
      '3',
      '0.75',
      '4600000',
      ...['1', '0', '2', ...zeros(10)],
      ...['1000000', '0', '3600000', ...zeros(10)],
    ]);
    const { rows } = await pool.query<{ changes: Json }>(
      "SELECT changes FROM logs.audit_event WHERE action = 'analytics.data.export' AND entity_id = $1",
      [queued.body['id']],
    );
    expect(rows[0]?.changes).toMatchObject({
      report: 'cohort',
      row_count: 2,
      filter: { from: MEHR, territory_id: null },
    });
  });

  it('stays off (404) without the flag; dashboard revenue by campaign needs attribution', async () => {
    const dashboard = await send(people.manager1, `GET /reports/dashboard?${period}`);
    expect(dashboard.status).toBe(200);
    expect(dashboard.body).not.toHaveProperty('campaign_revenue');
    const campaign = await creditCampaign();
    const query = `GET /reports/dashboard?${period}&attribution_model=linear`;
    expect((await send(people.manager1, query)).body['campaign_revenue']).toMatchObject({
      model: 'linear',
      items: [{ campaign_id: campaign, name: null, deals: 0.5, revenue: 500_000 }],
    });
    expect((await send(people.analyst, query)).body).not.toHaveProperty('campaign_revenue');
    await pool.query(
      "UPDATE conf.value SET value = 'false' WHERE key = 'feature.sales.forecast' AND tenant_id = $1",
      [tenant],
    );
    const off = await send(people.manager1, `GET /reports/sales/cohorts?${period}`);
    expect([off.status, off.body['code']]).toEqual([404, 'FEATURE_DISABLED']);
    const csv = await send(people.manager1, 'POST /reports/dashboard/exports', {
      report: 'cohort',
    });
    expect([csv.status, csv.body['code']]).toEqual([404, 'FEATURE_DISABLED']);
  });
});
