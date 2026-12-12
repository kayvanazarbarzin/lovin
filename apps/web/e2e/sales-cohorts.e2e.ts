// T-507 in a real browser against real Keycloak and the analytics API, with `feature.sales.forecast`
// and `feature.marketing.attribution` on: a manager opens the lead cohorts, sees this month's
// cohort with its won lead, opens the month's leads, then sees revenue by campaign on the sales
// dashboard. axe finds nothing on either page.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { analyticsRoutes, refreshSalesAnalytics } from '@lavin/api';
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
const unit = randomUUID();
const team = randomUUID();
const manager: RealmUser = { username: 'cohort1', password: randomBytes(12).toString('hex') };
const now = Date.now();
const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString();

test.describe.configure({ mode: 'serial' });

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

const setting = (key: string, value: unknown, user: string) =>
  pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4)`,
    [key, tenant, JSON.stringify(value), user],
  );

const record = (entity: string, id: string, fields: object, at: string) =>
  pool.query(
    `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, team_id, fields,
       created_at, changed_at) VALUES ($1, $2, $3, 1, $4, $5, $6, $6)`,
    [tenant, entity, id, team, fields, at],
  );

/** Two leads of today, one with a 3,000,000 won deal credited to campaign «پاییز». */
async function seedSales(user: string) {
  const stages = [
    { id: 'new', name: 'جدید', probability: 10 },
    { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
  ];
  const pipeline = { key: 'b2b', name: 'فروش', transitions: { new: ['won'] }, stages };
  await setting(PIPELINES_KEY, { pipelines: [pipeline] }, user);
  await record('lead', '501', { status: 'converted' }, daysAgo(0));
  await record('lead', '502', { status: 'new' }, daysAgo(0));
  const deal = { pipeline_key: 'b2b', pipeline_version: 1, stage: 'won', amount: 3_000_000 };
  await record(
    'deal',
    '701',
    { ...deal, lead_id: recordAggregateId(tenant, 'lead', '501') },
    daysAgo(0),
  );
  const period = [daysAgo(60), daysAgo(-60)];
  const workspace = await one(
    `INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, owner_id, starts_at, ends_at)
     VALUES ($1, $2, 'پاییز', $3, $4, $5) RETURNING id`,
    [tenant, unit, user, ...period],
  );
  const campaign = await one(
    `INSERT INTO mktg.campaign (tenant_id, business_unit_id, workspace_id, owner_id, name,
       starts_at, ends_at) VALUES ($1, $2, $3, $4, 'پاییز', $5, $6) RETURNING id`,
    [tenant, unit, workspace, user, ...period],
  );
  await pool.query(
    `INSERT INTO mktg.attribution_credit (tenant_id, model, deal_record_id, campaign_id, channel,
       credit, share, touches, won_at) VALUES ($1, 'first_touch', '701', $2, 'bale', 3000000, 1,
       1, now())`,
    [tenant, campaign],
  );
}

async function seed(subject: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  await pool.query(
    "INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $3, 'تیم')",
    [tenant, team, unit],
  );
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
  await setting('feature.sales.forecast', true, user);
  await setting('feature.marketing.attribution', true, user);
  await seedSales(user);
  await refreshSalesAnalytics(pool);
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
  api = await startApi(pool, realm.keycloakUrl, (audit) => [analyticsRoutes({ pool, audit })]);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'cohorts' });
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

test('a manager reads lead cohorts and campaign revenue', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/analytics/cohorts`, realm, manager);
  await hydrated(page);
  await expect(page.getByRole('heading', { name: 'هم‌گروه‌های لید (Cohort)' })).toBeVisible();
  const row = page.getByRole('table', { name: 'هم‌گروه‌های لید (Cohort)' }).getByRole('row').nth(1);
  await expect(row).toContainText('۵۰');
  await expect(row).toContainText('۳٬۰۰۰٬۰۰۰');
  await expectNoAxeViolations(page);
  await row.getByRole('rowheader').getByRole('link').click();
  await expect(page).toHaveURL(/month=\d{4}-\d{2}/u);
  await hydrated(page);
  const cell = page.getByRole('region', { name: /لیدهای/u });
  await expect(cell.getByRole('row')).toHaveCount(3);
  await expectNoAxeViolations(page);
  await page.goto(`${base}/analytics`);
  await hydrated(page);
  const revenue = page.getByRole('region', { name: 'درآمد کمپین‌ها (انتساب)' });
  await expect(revenue.getByRole('row', { name: /پاییز/u })).toContainText('۳٬۰۰۰٬۰۰۰');
  await expectNoAxeViolations(page);
});
