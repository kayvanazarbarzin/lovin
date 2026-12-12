// T-504 in a real browser against real Keycloak and real Corteza (deal projection running), with
// `feature.sales.forecast` on: a sales manager creates a deal with its expected close day (typed
// into the Jalali date picker) and the commit category; the forecast page of the current month
// shows team A's quota with the deal's weighted (10 %) and commit amounts, opens the deal behind
// them and the trend (no snapshot yet). axe finds nothing on the deal form or the forecast page.
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { analyticsRoutes, quotaRoutes } from '@lavin/api';
import { startProjector } from '@lavin/crm-adapter';
import { formatNumber, fromJalali, jalaliOf } from '@lavin/i18n';
import {
  activateVersion,
  CATALOG,
  insertVersion,
  PIPELINES_KEY,
  settingRef,
  syncDefinitions,
} from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startDatabase } from './support/api-stack.ts';
import {
  addPerson,
  seedOrganization,
  startCrmApi,
  type Organization,
} from './support/crm-stack.ts';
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
let backend: Awaited<ReturnType<typeof startCrmApi>>;
let projector: ReturnType<typeof startProjector> | undefined;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let org: Organization;
let managerId: string;
const manager: RealmUser = { username: 'manager1', password: randomBytes(12).toString('hex') };
const today = jalaliOf(new Date());

test.describe.configure({ mode: 'serial' });

async function publishPipeline() {
  const definition = CATALOG.find((item) => item.key === PIPELINES_KEY);
  if (!definition) throw new Error('pipeline setting missing');
  const stages = [
    { id: 'new', name: 'جدید', probability: 10 },
    { id: 'won', name: 'موفق', probability: 100, outcome: 'won' as const },
    { id: 'lost', name: 'ناموفق', probability: 0, outcome: 'lost' as const },
  ];
  const pipeline = {
    key: 'b2b',
    name: 'فروش سازمانی',
    stages,
    transitions: { new: ['won', 'lost'] },
  };
  const ref = settingRef(definition, org.tenant, 'prod');
  const client = await pool.connect();
  try {
    const value = { pipelines: [pipeline] };
    const version = await insertVersion(client, ref, {
      value,
      actorId: managerId,
      status: 'draft',
    });
    await activateVersion(client, ref, version.id, { from: 'draft', replaced: 'superseded' });
  } finally {
    client.release();
  }
}

/** The flag on and team A's quota of 6,000,000 for the current Jalali month. */
async function seedForecast() {
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.sales.forecast', $1, 'prod', 'true', 1, 'active', $2)`,
    [org.tenant, managerId],
  );
  const next =
    today.month === 12
      ? { year: today.year + 1, month: 1 }
      : { year: today.year, month: today.month + 1 };
  await pool.query(
    `INSERT INTO sale.quota (tenant_id, team_id, owner_type, owner_id, period_kind, period_year,
                             period_number, starts_at, ends_at, target_amount, created_by)
     VALUES ($1, $2, 'team', $2, 'month', $3, $4, $5, $6, 6000000, $7)`,
    [
      org.tenant,
      org.teamA,
      today.year,
      today.month,
      fromJalali({ year: today.year, month: today.month, day: 1 }),
      fromJalali({ ...next, day: 1 }),
      managerId,
    ],
  );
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
  pool = new pg.Pool({ ...database.app, max: 6 });
  backend = await startCrmApi(pool, realm.keycloakUrl, ({ pool: db, audit }) => [
    quotaRoutes({ pool: db, audit }),
    analyticsRoutes({ pool: db, audit }),
  ]);
  org = await seedOrganization(pool, realm.secrets.tenantId);
  managerId = await addPerson(pool, org, {
    subject: await createRealmUser(realm, manager),
    username: manager.username,
    role: 'sales_manager',
    team: org.teamA,
  });
  projector = startProjector({
    ...backend.repository,
    pool,
    tenantId: org.tenant,
    entities: ['deal'],
    intervalMs: 300,
  });
  await syncDefinitions(pool, CATALOG);
  await publishPipeline();
  await seedForecast();
  const name = 'sales-forecast';
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: backend.api.url, name });
});

test.afterAll(async () => {
  stopWeb(web);
  await projector?.stop();
  await backend?.api.app.close();
  await pool?.end();
  await Promise.all([
    database?.container.stop(),
    backend?.corteza.stop(),
    realm?.stop(),
    valkey?.container.stop(),
  ]);
});

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  await page.waitForLoadState('networkidle');
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

/** Today as typed into the date picker, e.g. ۱۴۰۵/۰۹/۲۱. */
function typedToday() {
  const pad = (value: number) => formatNumber(value, 'fa').padStart(2, '۰');
  return `${formatNumber(today.year, 'fa').replace('٬', '')}/${pad(today.month)}/${pad(today.day)}`;
}

test('a committed deal closing this month shows in the forecast and its drilldown', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/deals`, realm, manager);
  // The sign-in return path drops the query: open the new-deal form afterwards.
  await page.goto(`${base}/crm/deals/new?pipeline=b2b`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('عنوان', { exact: true }).fill('سرور سازمانی');
  await page.getByLabel('مبلغ', { exact: true }).fill('۱٬۰۰۰٬۰۰۰');
  const day = page.getByLabel('تاریخ بستن مورد انتظار', { exact: true });
  await day.fill(typedToday());
  await day.blur();
  await page.getByLabel('دستهٔ پیش‌بینی').selectOption({ label: 'قطعی' });
  await expectNoAxeViolations(page);
  await page.getByRole('button', { name: 'ایجاد', exact: true }).click();
  await page.waitForURL(/\/crm\/deals\/[0-9a-f-]{36}$/u);
  await expect(page.getByLabel('دستهٔ پیش‌بینی')).toHaveValue('commit');

  const forecast = `${base}/analytics/forecast?kind=month&year=${today.year}&number=${today.month}&by=team`;
  await expect(async () => {
    await page.goto(forecast);
    await expect(page.getByRole('cell', { name: '۱۰۰٬۰۰۰', exact: true })).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'پیش‌بینی فروش' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '۱٬۰۰۰٬۰۰۰', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: '۰٪', exact: true })).toBeVisible();
  await expectNoAxeViolations(page);

  await page.getByRole('link', { name: 'تیم الف', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'معامله‌های تیم الف' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'سرور سازمانی' })).toBeVisible();
  await expect(page.getByText('هنوز عکس هفتگی برای این صاحب ثبت نشده است.')).toBeVisible();
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  await expectNoAxeViolations(page);
});
