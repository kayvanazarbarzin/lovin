// T-330 in a real browser against real Keycloak and the analytics API: the super admin picks the
// Jalali range 11 Dey – 11 Bahman 1405 (lead 3 of Esfand falls outside), then the Bale channel; the
// URL carries the UTC starts of the chosen days, the figures follow, and the converted bar opens
// the lead drilldown with the customer's name. An analyst (no `crm.lead.export`) sees the same
// leads without name or phone. axe finds nothing on each page.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { analyticsRoutes, refreshSalesAnalytics } from '@lavin/api';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import {
  breakGlassSubject,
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
const unit = randomUUID();
const team = randomUUID();
const analyst: RealmUser = { username: 'analyst1', password: randomBytes(12).toString('hex') };
/** 11 Dey and 11 Bahman 1405 at 00:00 in Tehran (UTC+03:30). */
const DEY_11 = '2026-12-31T20:30:00.000Z';
const BAHMAN_11 = '2027-01-30T20:30:00.000Z';
const PERIOD = `from=${encodeURIComponent(DEY_11)}&to=${encodeURIComponent(BAHMAN_11)}`;

test.describe.configure({ mode: 'serial' });

async function person(tenant: string, subject: string, username: string, role: string) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source, business_unit_id)
     VALUES ($1, $2, $3, $3, 'local', $4) RETURNING id`,
    [tenant, subject, username, unit],
  );
  const scope = role === 'super_admin' ? ['tenant', null] : ['business_unit', unit];
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, $4::auth.scope_type, $5 FROM auth.role
      WHERE tenant_id IS NULL AND key = $3`,
    [tenant, rows[0]?.id, role, ...scope],
  );
}

async function seed(tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  await pool.query(
    "INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $3, 'فروش')",
    [tenant, team, unit],
  );
  const lead = (id: string, fields: Record<string, unknown>, at: string) =>
    pool.query(
      `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, team_id, fields,
         created_at, changed_at) VALUES ($1, 'lead', $2, 1, $3, $4, $5, $5)`,
      [tenant, id, team, fields, at],
    );
  const ali = { full_name: 'علی رضایی', phone: '+989120000001' };
  await lead('1', { status: 'converted', utm_source: 'bale', ...ali }, '2027-01-05T08:00:00Z');
  await lead('2', { status: 'new', source: 'form', full_name: 'مریم' }, '2027-01-10T08:00:00Z');
  await lead('3', { status: 'new', utm_source: 'bale' }, '2027-03-01T08:00:00Z');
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
  api = await startApi(pool, realm.keycloakUrl, (audit) => [analyticsRoutes({ pool, audit })]);
  const tenant = realm.secrets.tenantId;
  await seed(tenant);
  await person(tenant, await breakGlassSubject(realm), 'breakglass', 'super_admin');
  await person(tenant, await createRealmUser(realm, analyst), analyst.username, 'analyst');
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'analytics' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

const hydrated = (page: Page) => page.waitForLoadState('networkidle');

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

async function pickDate(page: Page, label: string, text: string) {
  const input = page.getByLabel(label, { exact: true });
  await input.fill(text);
  await input.blur();
}

test('Jalali range and channel filter the figures; the funnel opens the drilldown; axe 0', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/analytics`, realm);
  await hydrated(page);
  await pickDate(page, 'از تاریخ', '1405/10/11');
  await pickDate(page, 'تا تاریخ', '1405/11/11');
  await page.getByRole('button', { name: 'اعمال فیلتر' }).click();
  await expect(page).toHaveURL(new RegExp(`from=${encodeURIComponent(DEY_11)}`, 'u'));
  await expect(page).toHaveURL(new RegExp(`to=${encodeURIComponent(BAHMAN_11)}`, 'u'));
  await expect(page.getByTestId('period')).toHaveText('از ۱۱ دی ۱۴۰۵ تا ۱۱ بهمن ۱۴۰۵');
  await expect(page.getByTestId('kpi-leads').locator('dd')).toHaveText('۲');
  await hydrated(page);
  await page.getByRole('combobox', { name: 'کانال' }).click();
  await page.getByRole('option', { name: 'bale' }).click();
  await page.getByRole('button', { name: 'اعمال فیلتر' }).click();
  await expect(page).toHaveURL(/channel=bale/u);
  await expect(page.getByTestId('kpi-leads').locator('dd')).toHaveText('۱');
  await expect(page.getByTestId('kpi-conversion').locator('dd')).toHaveText('۱۰۰٪');
  await expectNoAxeViolations(page);
  await page
    .getByTestId('funnel')
    .getByRole('link', { name: /تبدیل‌شده/u })
    .click();
  await expect(page).toHaveURL(/\/analytics\/leads\?.*status=converted/u);
  await expect(page.getByRole('heading', { name: 'ریز لیدها' })).toBeVisible();
  await expect(page.getByRole('table')).toContainText('علی رضایی');
  await expect(page.getByRole('table')).toContainText('+989120000001');
  // A click before hydration is lost: click until the export reports that it was queued.
  const queued = page.getByTestId('export').getByRole('status');
  await expect(async () => {
    await page.getByRole('button', { name: 'خروجی CSV' }).click();
    await expect(queued).toHaveText('در صف ساخت…', { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await expectNoAxeViolations(page);
});

test('the analyst drilldown shows no name or phone; axe 0', async ({ page }) => {
  test.setTimeout(300_000);
  const url = `${base}/analytics/leads?${PERIOD}`;
  await signIn(page, url, realm, analyst);
  await hydrated(page);
  const table = page.getByRole('table');
  await expect(table.locator('tbody tr')).toHaveCount(2);
  await expect(table).not.toContainText('علی رضایی');
  await expect(table).not.toContainText('+98912');
  await expect(table).not.toContainText('مریم');
  await expectNoAxeViolations(page);
});
