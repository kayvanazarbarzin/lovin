// @integration — T-505 ad spend sources and data-quality labels (MKT-008) on a migrated DB with the
// real matrix, behind `feature.marketing.ads`. Seed: the AT-15 ROI seed plus Nowruz leads from ads
// (test-support/ads.ts). Every platform template imports with provenance; importing the same file
// again changes nothing; per channel CPL, CAC and ROAS equal the hand-computed values; a figure
// with one estimated row is `estimated`; spend needs `analytics.financial.view`.
import { loadAccess } from '@lavin/authz';
import { isFeatureEnabled } from '@lavin/settings';
import { createTestIssuer, disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { marketingRoutes } from './modules/marketing/index.ts';
import { ids, people, seedAds, tenant } from './test-support/ads.ts';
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
  await seedAds(pool, issuer);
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

async function send(who: TestPerson, line: string, body?: unknown, csv?: string) {
  const [method, url] = line.split(' ') as ['GET' | 'POST' | 'PUT', string];
  const reply = await app.inject({
    method,
    url: '/api/v1' + url,
    headers: { ...who.headers, ...(csv !== undefined ? { 'content-type': 'text/csv' } : {}) },
    ...(csv !== undefined ? { payload: csv } : body ? { payload: body as Json } : {}),
  });
  return { status: reply.statusCode, body: reply.json() as Json };
}

const accounts: Record<string, string> = {};
const metricRows = async () =>
  (
    await pool.query(
      `SELECT ad_set_id, day::text, spend::text, label, source, import_id, updated_at
         FROM mktg.ad_metric WHERE tenant_id = $1 ORDER BY ad_set_id, day`,
      [tenant],
    )
  ).rows;

async function account(platform: string, campaign: string, setId: string) {
  const made = await send(people.managerA, 'POST /marketing/ad-accounts', {
    business_unit_id: ids.unitA,
    platform,
    external_id: `${platform}-1`,
    name: `حساب ${platform}`,
    currency: 'IRR',
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  accounts[platform] = made.body['id'] as string;
  const set = await send(people.managerA, 'POST /marketing/ad-sets', {
    ad_account_id: made.body['id'],
    campaign_id: campaign,
    external_id: setId,
    name: `مجموعه ${setId}`,
  });
  expect(set.status, JSON.stringify(set.body)).toBe(201);
}

const importFile = (platform: string, csv: string, who = people.managerA) =>
  send(who, `POST /marketing/ad-accounts/${accounts[platform]}/import`, undefined, csv);

const FILES: Record<string, string> = {
  yektanet: [
    'تاریخ,شناسه تبلیغ,عنوان تبلیغ,هزینه (ریال),نمایش,کلیک',
    '۱۴۰۵/۱۰/۰۱,ad-7,بنر,"۱٬۲۰۰٬۰۰۰",۱۰۰۰,۲۰',
    '1405/10/02,ad-7,بنر,800000,500,10',
  ].join('\n'),
  tapsell: [
    'تاریخ,شناسه کمپین,نام کمپین,هزینه,تعداد نمایش,تعداد کلیک,برآورد',
    '1405/10/01,c-9,ویدئو,300000,700,7,بله',
    '1405/10/02,c-9,ویدئو,200000,300,3,',
  ].join('\n'),
  google_ads:
    'Day,Ad group ID,Ad group,Cost,Impr.,Clicks,Currency code\n2026-12-22,g1,x,100000,90,9,IRR',
  meta: 'Day,Ad set ID,Ad set name,Amount spent (IRR),Impressions,Clicks (all)\n2026-12-22,m1,x,70000,80,8',
  other: 'day,ad_set_id,spend,impressions,clicks\n2026-12-22,o1,50000,60,6',
};

describe('T-505 ad spend sources', () => {
  it('stays off (404) until the tenant turns the flag on', async () => {
    const off = await send(people.managerA, 'GET /reports/marketing/ads');
    expect([off.status, off.body['code']]).toEqual([404, 'FEATURE_DISABLED']);
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
         activated_at) VALUES ('feature.marketing.ads', $1, 'prod', 'true', 1, 'active', $2, now())`,
      [tenant, people.managerA.id],
    );
    expect((await send(people.managerA, 'GET /marketing/ad-platforms')).status).toBe(200);
  });

  it('imports every platform template with provenance; the same file again changes nothing', async () => {
    await account('yektanet', ids.nowruz, 'ad-7');
    await account('tapsell', ids.nowruz, 'c-9');
    await account('google_ads', ids.yalda, 'g1');
    await account('meta', ids.yalda, 'm1');
    await account('other', ids.yalda, 'o1');
    const counts: Record<string, number> = { yektanet: 2, tapsell: 2 };
    for (const [platform, csv] of Object.entries(FILES)) {
      const first = await importFile(platform, csv);
      expect(first.status, JSON.stringify(first.body)).toBe(201);
      expect(first.body).toMatchObject({
        rows: counts[platform] ?? 1,
        changed: counts[platform] ?? 1,
      });
    }
    const before = await metricRows();
    expect(before).toHaveLength(7);
    expect(new Set(before.map((row) => `${row['source']}|${row['label']}`))).toEqual(
      new Set([
        'csv:yektanet|import',
        'csv:tapsell|estimated',
        'csv:tapsell|import',
        'csv:google_ads|import',
        'csv:meta|import',
        'csv|import',
      ]),
    );
    expect(before.find((row) => row['spend'] === '1200000.00')?.['day']).toBe('2026-12-22');
    const again = await importFile('yektanet', FILES['yektanet'] as string);
    expect(again.body).toMatchObject({ rows: 2, changed: 0 });
    expect(await metricRows()).toEqual(before);
  });

  it('refuses a file with an unknown ad set or another currency and saves nothing', async () => {
    const before = await metricRows();
    const bad =
      'Day,Ad group ID,Cost,Impr.,Clicks,Currency code\n2026-12-23,g1,1,1,1,USD\n2026-12-23,zz,1,1,1,IRR';
    const refused = await importFile('google_ads', bad);
    expect(refused.status).toBe(422);
    expect(refused.body['errors']).toEqual([
      { path: '/rows/2/currency', message: 'currency_mismatch' },
      { path: '/rows/3/ad_set_id', message: 'unknown_ad_set' },
    ]);
    expect(
      (await importFile('google_ads', FILES['google_ads'] as string, people.managerB)).status,
    ).toBe(404);
    expect(await metricRows()).toEqual(before);
  });

  it('computes CPL, CAC and ROAS per channel; the total carries the weakest label', async () => {
    const cost = await send(people.managerA, `POST /campaigns/${ids.nowruz}/costs`, {
      amount: '1000000',
      period_starts_at: '2026-12-21T20:30:00Z',
      period_ends_at: '2027-01-20T20:30:00Z',
      source: 'فاکتور',
    });
    expect(cost.status).toBe(201);
    const report = await send(people.managerA, 'GET /reports/marketing/ads');
    expect(report.status).toBe(200);
    const nowruz = (report.body['campaigns'] as Json[]).find(
      (row) => row['campaign_id'] === ids.nowruz,
    ) as Json;
    const channel = (key: string) =>
      (nowruz['channels'] as Json[]).find((row) => row['channel'] === key);
    expect(channel('yektanet')).toMatchObject({
      impressions: { value: 1500, label: 'import' },
      clicks: { value: 30, label: 'import' },
      leads: { value: 2, label: 'api', source: 'crm' },
      spend: {
        value: 2_000_000,
        label: 'import',
        provenance: [{ source: 'csv:yektanet', rows: 2 }],
      },
      cost_per_lead: { value: 1_000_000, label: 'import' },
      won: { value: 1 },
      cac: { value: 2_000_000 },
      revenue: { value: 6_000_000 },
      roas: { value: 3, label: 'import' },
    });
    expect(channel('tapsell')).toMatchObject({
      spend: { value: 500_000, label: 'estimated' },
      leads: { value: 1 },
      cost_per_lead: { value: 500_000, label: 'estimated' },
      cac: { value: null },
      roas: { value: 0 },
    });
    expect(channel('')).toMatchObject({
      leads: { value: 2 },
      spend: { value: 1_000_000, label: 'manual' },
      revenue: { value: 8_000_000 },
    });
    expect(nowruz['total']).toMatchObject({
      impressions: { value: 2500, label: 'estimated' },
      leads: { value: 5 },
      won: { value: 3 },
      spend: { value: 3_500_000, label: 'estimated' },
      cost_per_lead: { value: 700_000, label: 'estimated' },
      cac: { value: 1_166_666.67 },
      revenue: { value: 14_000_000 },
      roas: { value: 4, label: 'estimated' },
    });
  });

  it('follows marketing.analytics.view and analytics.financial.view', async () => {
    const analyst = await send(people.analystA, 'GET /reports/marketing/ads');
    const nowruz = (analyst.body['campaigns'] as Json[]).find(
      (row) => row['campaign_id'] === ids.nowruz,
    ) as Json;
    expect(Object.keys(nowruz['total'] as Json)).toEqual(['impressions', 'clicks', 'leads']);
    const other = await send(people.managerB, 'GET /reports/marketing/ads');
    expect((other.body['campaigns'] as Json[]).map((row) => row['campaign_id'])).toEqual([
      ids.bahar,
    ]);
    const listB = await send(people.managerB, 'GET /marketing/ad-accounts');
    expect(listB.body['items']).toEqual([]);
    expect((await send(people.creatorA, 'GET /reports/marketing/ads')).status).toBe(403);
    const typed = await send(people.analystA, 'POST /marketing/ad-accounts', {
      business_unit_id: ids.unitA,
      platform: 'other',
      external_id: 'x',
      name: 'x',
      currency: 'IRR',
    });
    expect(typed.status).toBe(403);
  });
});
