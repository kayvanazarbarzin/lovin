// @integration — T-506 attribution models (MKT-008, SALE-010) on a migrated DB with the real matrix,
// behind `feature.marketing.attribution` (seed: test-support/attribution.ts). The seeded journeys
// give the hand-computed credit for every model; each deal's credits sum to its amount; touches
// outside the lookback window or after the win get nothing; the ROI report reads multi-touch
// credits; money and scope follow `marketing.analytics.view` and `analytics.financial.view`.
import { loadAccess } from '@lavin/authz';
import { isFeatureEnabled } from '@lavin/settings';
import { createTestIssuer, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { marketingRoutes, refreshAllAttribution } from './modules/marketing/index.ts';
import { ids, people, seedAttribution, tenant, W } from './test-support/attribution.ts';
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
  await seedAttribution(pool, issuer);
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

async function send(who: TestPerson, line: string) {
  const [method, url] = line.split(' ') as ['GET' | 'POST', string];
  const reply = await app.inject({ method, url: '/api/v1' + url, headers: who.headers });
  return { status: reply.statusCode, body: reply.json() as Json };
}

/** model → "deal|campaign|channel" → credit. */
async function creditsByModel() {
  const { rows } = await pool.query<Json>(
    `SELECT model, deal_record_id, campaign_id, channel, credit::text, won_at
       FROM mktg.attribution_credit WHERE tenant_id = $1 ORDER BY 1, 2, 3, 4`,
    [tenant],
  );
  const result: Record<string, Record<string, string>> = {};
  for (const row of rows) {
    const name = row['campaign_id'] === ids.x ? 'X' : row['campaign_id'] === ids.y ? 'Y' : 'Z';
    const model = String(row['model']);
    result[model] = {
      ...result[model],
      [`${row['deal_record_id']}|${name}|${row['channel']}`]: String(row['credit']),
    };
  }
  return result;
}

const campaign = (report: Json, id: string) =>
  (report['campaigns'] as Json[]).find((row) => row['campaign_id'] === id) as Json;

describe('T-506 attribution models', () => {
  it('stays off (404) until the tenant turns the flag on, also for multi-touch ROI', async () => {
    const off = await send(people.managerA, 'GET /reports/marketing/attribution');
    expect([off.status, off.body['code']]).toEqual([404, 'FEATURE_DISABLED']);
    const roi = await send(people.managerA, 'GET /reports/marketing/roi?model=linear');
    expect([roi.status, roi.body['code']]).toEqual([404, 'FEATURE_DISABLED']);
    expect((await send(people.managerA, 'GET /reports/marketing/roi')).status).toBe(200);
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
         activated_at) VALUES ('feature.marketing.attribution', $1, 'prod', 'true', 1, 'active',
         $2, now())`,
      [tenant, people.managerA.id],
    );
    const empty = await send(people.managerA, 'GET /reports/marketing/attribution');
    expect(empty.body).toMatchObject({ refreshed_at: null, lookback_days: null });
  });

  it('credits the seeded journeys as computed by hand for every model', async () => {
    const refreshed = await send(people.managerA, 'POST /reports/marketing/attribution/refresh');
    expect(refreshed.body).toMatchObject({ lookback_days: 30, half_life_days: 7 });
    expect(await refreshAllAttribution(pool)).toBeGreaterThanOrEqual(1);
    const other = { '402|Y|': '1000000.00', '404|Z|': '5000000.00' };
    expect(await creditsByModel()).toEqual({
      first_touch: { '401|X|yektanet': '7000000.00', ...other },
      last_touch: { '401|Y|bale': '7000000.00', ...other },
      linear: { '401|X|yektanet': '4666666.67', '401|Y|bale': '2333333.33', ...other },
      time_decay: { '401|X|yektanet': '3000000.00', '401|Y|bale': '4000000.00', ...other },
      position_based: { '401|X|yektanet': '4200000.00', '401|Y|bale': '2800000.00', ...other },
    });
  });

  it('sums each deal to its amount, ignores touches outside the window, dates the win', async () => {
    const { rows } = await pool.query<Json>(
      `SELECT model, deal_record_id, sum(credit)::text AS total, min(won_at) AS won_at
         FROM mktg.attribution_credit WHERE tenant_id = $1 GROUP BY 1, 2 ORDER BY 1, 2`,
      [tenant],
    );
    const amounts: Record<string, string> = {
      '401': '7000000.00',
      '402': '1000000.00',
      '404': '5000000.00',
    };
    expect(rows).toHaveLength(15);
    for (const row of rows) expect(row['total']).toBe(amounts[String(row['deal_record_id'])]);
    expect(rows.find((row) => row['deal_record_id'] === '401')?.['won_at']).toEqual(new Date(W));
    const channels = await pool.query(
      `SELECT DISTINCT channel FROM mktg.attribution_credit WHERE tenant_id = $1 ORDER BY 1`,
      [tenant],
    );
    expect(channels.rows.map((row: Json) => row['channel'])).toEqual(['', 'bale', 'yektanet']);
  });

  it('reports credits per campaign and channel with the unattributed deals', async () => {
    const report = await send(people.managerA, 'GET /reports/marketing/attribution?model=linear');
    expect(report.status).toBe(200);
    expect(report.body).toMatchObject({ model: 'linear', lookback_days: 30, half_life_days: 7 });
    expect(campaign(report.body, ids.x)).toMatchObject({
      deals: 0.67,
      touches: 2,
      revenue: 4_666_666.67,
      channels: [{ channel: 'yektanet', deals: 0.67, touches: 2, revenue: 4_666_666.67 }],
    });
    expect(campaign(report.body, ids.y)).toMatchObject({
      deals: 1.33,
      revenue: 3_333_333.33,
      channels: [
        { channel: '', deals: 1, touches: 1, revenue: 1_000_000 },
        { channel: 'bale', deals: 0.33, touches: 1, revenue: 2_333_333.33 },
      ],
    });
    expect(report.body['unattributed']).toEqual({ deals: 1, revenue: 2_000_000 });
    expect((report.body['campaigns'] as Json[]).map((row) => row['campaign_id'])).not.toContain(
      ids.z,
    );
  });

  it('feeds the ROI report under multi-touch models', async () => {
    const roi = await send(people.managerA, 'GET /reports/marketing/roi?model=time_decay');
    expect(roi.status).toBe(200);
    expect(roi.body).toMatchObject({ model: 'time_decay', leads_model: 'first_touch' });
    expect(roi.body['credits_refreshed_at']).toEqual(expect.any(String));
    expect(campaign(roi.body, ids.x)).toMatchObject({ revenue: { value: 3_000_000, deals: 1 } });
    expect(campaign(roi.body, ids.y)).toMatchObject({ revenue: { value: 5_000_000, deals: 2 } });
    expect(roi.body['unknown']).toMatchObject({ revenue: { value: 2_000_000, deals: 1 } });
  });

  it('follows marketing.analytics.view and analytics.financial.view', async () => {
    const analyst = await send(people.analystA, 'GET /reports/marketing/attribution?model=linear');
    expect(analyst.status).toBe(200);
    expect(campaign(analyst.body, ids.x)).not.toHaveProperty('revenue');
    expect(campaign(analyst.body, ids.x)).toMatchObject({ deals: 0.67 });
    expect(analyst.body).not.toHaveProperty('unattributed');
    const other = await send(people.managerB, 'GET /reports/marketing/attribution?model=linear');
    expect((other.body['campaigns'] as Json[]).map((row) => row['campaign_id'])).toEqual([ids.z]);
    expect(campaign(other.body, ids.z)).toMatchObject({ revenue: 5_000_000 });
    expect(other.body['unattributed']).toEqual({ deals: 0, revenue: 0 });
  });
});
