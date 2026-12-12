// T-506 in a real browser against real Keycloak and the marketing API, with
// `feature.marketing.attribution` on: a marketing manager opens the ROI page, switches to the linear
// model, computes the credits and sees the campaign's 4,000,000 won revenue split; the campaign
// page shows the credit per channel under position-based. axe finds nothing on either page.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { marketingRoutes } from '@lavin/api';
import { recordAggregateId } from '@lavin/crm-adapter';
import { CATALOG, PIPELINES_KEY, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import {
  createRealmUser,
  signIn,
  startValkey,
  startWeb,
  stopWeb,
  type RealmUser,
} from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let tenant: string;
let campaign: string;
const unit = randomUUID();
const manager: RealmUser = { username: 'attr1', password: randomBytes(12).toString('hex') };
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

test.describe.configure({ mode: 'serial' });

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

const setting = (key: string, value: unknown, user: string) =>
  pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4)`,
    [key, tenant, JSON.stringify(value), user],
  );

/** Campaign «کمپین زمستان», its two touches of one person and their 4,000,000 won deal. */
async function seedJourney(user: string) {
  const period = ['2026-11-01T00:00:00Z', '2027-06-01T00:00:00Z'];
  const workspace = await one(
    `INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, owner_id, starts_at, ends_at)
     VALUES ($1, $2, 'زمستان', $3, $4, $5) RETURNING id`,
    [tenant, unit, user, ...period],
  );
  campaign = await one(
    `INSERT INTO mktg.campaign (tenant_id, business_unit_id, workspace_id, owner_id, name,
       starts_at, ends_at) VALUES ($1, $2, $3, $4, 'کمپین زمستان', $5, $6) RETURNING id`,
    [tenant, unit, workspace, user, ...period],
  );
  const record = (entity: string, id: string, fields: object, at: string) =>
    pool.query(
      `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, fields, created_at,
         changed_at, deleted) VALUES ($1, $2, $3, 1, $4, $5, $5, $6)`,
      [tenant, entity, id, fields, at, id === '502'],
    );
  await record('lead', '501', { campaign_id: campaign, utm_source: 'yektanet' }, daysAgo(10));
  await record('lead', '502', { campaign_id: campaign, utm_source: 'bale' }, daysAgo(2)); // merged
  await pool.query(
    `INSERT INTO sale.lead_merge (tenant_id, kept_record_id, merged_record_ids, snapshot, status,
       merged_by) VALUES ($1, '501', '{502}', '{}', 'merged', $2)`,
    [tenant, user],
  );
  const lead = recordAggregateId(tenant, 'lead', '501');
  const deal = { pipeline_key: 'b2b', pipeline_version: 1, stage: 'won', amount: 4_000_000 };
  await record('deal', '701', { ...deal, lead_id: lead }, daysAgo(1));
}

/** Unit, a marketing manager, the flag and the pipeline, then the journey. */
async function seed(subject: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  const user = await one(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source,
       business_unit_id) VALUES ($1, $2, $3, $3, 'local', $4) RETURNING id`,
    [tenant, subject, manager.username, unit],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'business_unit', $3 FROM auth.role
      WHERE tenant_id IS NULL AND key = 'marketing_manager'`,
    [tenant, user, unit],
  );
  await setting('feature.marketing.attribution', true, user);
  const stages = [
    { id: 'new', name: 'جدید', probability: 10 },
    { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
  ];
  const pipeline = { key: 'b2b', name: 'فروش', transitions: { new: ['won'] }, stages };
  await setting(PIPELINES_KEY, { pipelines: [pipeline] }, user);
  await seedJourney(user);
}

test.beforeAll(async () => {
  test.setTimeout(900_000);
  const port = await freePort();
  base = `http://localhost:${port}`;
  [realm, valkey, database] = await Promise.all([
    startRealmStack({ LAVIN_WEB_URL: base }),
    startValkey(),
    startDatabase(),
  ]);
  pool = new pg.Pool({ ...database.app, max: 4 });
  tenant = realm.secrets.tenantId;
  await syncDefinitions(pool, CATALOG);
  await seed(await createRealmUser(realm, manager));
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    marketingRoutes({ pool, audit, webUrl: base }),
  ]);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'attribution' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([realm?.stop(), valkey?.container.stop(), database?.container.stop()]);
});

const hydrated = (page: Page) => page.waitForLoadState('networkidle');

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

test('a marketer switches the attribution model on the ROI and campaign pages', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/marketing/roi`, realm, manager);
  await hydrated(page);
  await expect(page.getByRole('heading', { name: 'بازده کمپین‌ها (ROI)' })).toBeVisible();
  const row = page.getByRole('row', { name: /کمپین زمستان/u });
  await expect(row).toContainText('۴٬۰۰۰٬۰۰۰');
  await expectNoAxeViolations(page);
  await page.getByLabel('مدل انتساب').selectOption('linear');
  await page.getByRole('button', { name: 'نمایش', exact: true }).click();
  await expect(page).toHaveURL(/model=linear/u);
  await hydrated(page);
  await expect(page.getByText('انتساب هنوز محاسبه نشده است.')).toBeVisible();
  await page.getByRole('button', { name: 'محاسبهٔ دوباره' }).click();
  await expect(page.getByText(/آخرین محاسبه:/u)).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText('۴٬۰۰۰٬۰۰۰');
  await expect(page.getByText('انتساب چه چیزی را نمی‌بیند؟')).toBeVisible();
  await expectNoAxeViolations(page);
  await page.goto(`${base}/marketing/campaigns/${campaign}?model=position_based`);
  await hydrated(page);
  const section = page.getByRole('region', { name: 'انتساب درآمد به کانال‌ها' });
  await expect(section.getByRole('row', { name: /yektanet/u })).toContainText('۲٬۰۰۰٬۰۰۰');
  await expect(section.getByRole('row', { name: /bale/u })).toContainText('۲٬۰۰۰٬۰۰۰');
  await expectNoAxeViolations(page);
});
