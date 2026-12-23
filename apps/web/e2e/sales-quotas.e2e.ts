// T-503 in a real browser against real Keycloak and the API on a migrated database, with
// `feature.sales.forecast` on: an administrator makes a territory from a customer group, gives the
// team a monthly quota and the territory a quarterly one (both labelled in Jalali), is refused an
// overlapping quota and the deletion of a territory that still has a quota. axe finds nothing.
// T-594: the administrator renames the territory and adds a group; a stale version is refused.
// T-597: the administrator moves a quota to another month with a new amount; an overlapping period
// and a stale version are refused in words.
import type { ChildProcess } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';
import { quotaRoutes } from '@lavin/api';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Locator, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startDatabase } from './support/api-stack.ts';
import { seedOrganization, startCrmApi } from './support/crm-stack.ts';
import {
  breakGlassSubject,
  confirmAction,
  signIn,
  startValkey,
  startWeb,
  stopWeb,
} from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let backend: Awaited<ReturnType<typeof startCrmApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;

test.describe.configure({ mode: 'serial' });

/** The break-glass user as super_admin, two customer groups and the feature flag on. */
async function seed() {
  const org = await seedOrganization(pool, realm.secrets.tenantId);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local') RETURNING id`,
    [org.tenant, await breakGlassSubject(realm)],
  );
  const userId = rows[0]?.id ?? '';
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'super_admin'`,
    [org.tenant, userId],
  );
  await pool.query(
    `INSERT INTO sale.customer_group (tenant_id, key, name, kind)
     VALUES ($1, 'tehran', 'مشتریان تهران', 'manual'), ($1, 'karaj', 'مشتریان کرج', 'manual')`,
    [org.tenant],
  );
  await syncDefinitions(pool, CATALOG);
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.sales.forecast', $1, 'prod', 'true', 1, 'active', $2)`,
    [org.tenant, userId],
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
  ]);
  await seed();
  const name = 'sales-quotas';
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: backend.api.url, name });
});

test.afterAll(async () => {
  stopWeb(web);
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

async function addQuota(page: Page, quota: { type: string; owner: string; period: string[] }) {
  const form = page.getByRole('form', { name: 'سهمیهٔ تازه' });
  await form.getByLabel('نوع صاحب سهمیه').selectOption({ label: quota.type });
  if (quota.type !== 'تیم') await form.getByLabel('تیم مسئول').selectOption({ label: 'تیم الف' });
  await form.getByLabel('صاحب سهمیه', { exact: true }).selectOption({ label: quota.owner });
  const [kind = 'ماه', number = ''] = quota.period;
  await form.getByLabel('نوع دوره').selectOption({ label: kind });
  await form.getByLabel(kind, { exact: true }).selectOption({ label: number });
  await form.getByLabel('مبلغ هدف (ریال)').fill('۵٬۰۰۰٬۰۰۰٬۰۰۰');
  await form.getByRole('button', { name: 'ثبت سهمیه' }).click();
  return form;
}

test('territories and quotas with Jalali periods, overlaps refused', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/settings/quotas`, realm);
  // The sign-in return path drops the query: open the fixed year afterwards.
  await page.goto(`${base}/admin/settings/quotas?year=1405`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { name: 'سهمیه‌ها و قلمروهای فروش' })).toBeVisible();

  const territory = page.getByRole('form', { name: 'قلمرو تازه' });
  await territory.getByLabel('نام قلمرو').fill('قلمرو تهران');
  await territory.getByLabel('مشتریان تهران').check();
  await territory.getByRole('button', { name: 'ساخت قلمرو' }).click();
  await expect(territory.getByText('قلمرو ساخته شد.')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'قلمرو تهران', exact: true })).toBeVisible();

  const monthly = await addQuota(page, { type: 'تیم', owner: 'تیم الف', period: ['ماه', 'مهر'] });
  await expect(monthly.getByText('سهمیه ثبت شد.')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'مهر ۱۴۰۵', exact: true })).toBeVisible();
  await addQuota(page, { type: 'قلمرو', owner: 'قلمرو تهران', period: ['فصل', 'فصل ۳'] });
  await expect(page.getByRole('cell', { name: 'فصل ۳ ۱۴۰۵', exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  await expectNoAxeViolations(page);

  const again = await addQuota(page, { type: 'تیم', owner: 'تیم الف', period: ['ماه', 'مهر'] });
  await expect(again.getByRole('alert')).toHaveText(
    'این صاحب در همین بازهٔ زمانی سهمیهٔ دیگری دارد.',
  );
  await page.getByRole('button', { name: 'حذف قلمرو تهران' }).click();
  await confirmAction(page, 'حذف قلمرو تهران');
  await expect(page.getByText('این قلمرو سهمیهٔ فعال دارد و حذف نمی‌شود.')).toBeVisible();
  await page.getByRole('button', { name: 'حذف تیم: تیم الف' }).click();
  await confirmAction(page, 'حذف تیم: تیم الف');
  await expect(page.getByRole('cell', { name: 'مهر ۱۴۰۵', exact: true })).toHaveCount(0);
});

test('a territory is renamed and given another group; a stale version is refused', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/settings/quotas`, realm);
  await page.goto(`${base}/admin/settings/quotas?year=1405`);
  await page.waitForLoadState('networkidle');

  await page.getByRole('button', { name: 'ویرایش قلمرو تهران' }).click();
  const form = page.getByRole('form', { name: 'ویرایش قلمرو قلمرو تهران' });
  await expect(form.getByLabel('نام قلمرو')).toHaveValue('قلمرو تهران');
  await expect(form.getByLabel('مشتریان تهران')).toBeChecked();
  await expect(form.getByLabel('مشتریان کرج')).not.toBeChecked();
  await expectNoAxeViolations(page);
  await form.getByLabel('نام قلمرو').fill('قلمرو تهران بزرگ');
  await form.getByLabel('مشتریان کرج').check();
  await form.getByRole('button', { name: 'ذخیره' }).click();

  const fresh = page.getByRole('form', { name: 'قلمرو تازه' });
  await expect(fresh.getByRole('status')).toHaveText('قلمرو ذخیره شد.');
  await expect(page.getByRole('cell', { name: 'قلمرو تهران بزرگ', exact: true })).toBeVisible();
  const groups = page.getByRole('cell', { name: 'مشتریان تهران، مشتریان کرج', exact: true });
  await expect(groups).toBeVisible();
  // The territory's quarterly quota names its owner from the territory as it is now.
  await expect(
    page.getByRole('cell', { name: 'قلمرو: قلمرو تهران بزرگ', exact: true }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'ویرایش قلمرو تهران بزرگ' }).click();
  const again = page.getByRole('form', { name: 'ویرایش قلمرو قلمرو تهران بزرگ' });
  await pool.query(
    `UPDATE sale.territory SET version = version + 1 WHERE name = 'قلمرو تهران بزرگ'`,
  );
  await again.getByLabel('نام قلمرو').fill('قلمرو غرب');
  await again.getByRole('button', { name: 'ذخیره' }).click();
  await expect(again.getByRole('alert')).toHaveText(
    'این مورد در این فاصله تغییر کرده است. صفحه را دوباره باز کنید و دوباره تلاش کنید.',
  );
  await again.getByRole('button', { name: 'انصراف' }).click();
  await expect(fresh.getByLabel('نام قلمرو')).toHaveValue('');
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'قلمرو غرب', exact: true })).toHaveCount(0);
});

/** The quota row of a Jalali period, as the table shows it. */
const quotaRow = (page: Page, period: string) =>
  page.getByRole('row', { name: new RegExp(period, 'u') });

async function editTeamQuota(page: Page, period: string) {
  await quotaRow(page, period).getByRole('button', { name: 'ویرایش تیم: تیم الف' }).click();
  return page.getByRole('form', { name: 'ویرایش سهمیهٔ تیم: تیم الف' });
}

async function choosePeriod(form: Locator, kind: string, number: string) {
  await form.getByLabel('نوع دوره').selectOption({ label: kind });
  await form.getByLabel(kind, { exact: true }).selectOption({ label: number });
}

/** A version bumped behind the page's back: the next save carries a stale If-Match. */
async function staleSaveRefused(page: Page) {
  const stale = await editTeamQuota(page, 'دی ۱۴۰۵');
  await pool.query(
    `UPDATE sale.quota SET version = version + 1 WHERE period_kind = 'month' AND period_number = 10`,
  );
  await stale.getByLabel('مبلغ هدف (ریال)').fill('۱٬۰۰۰');
  await stale.getByRole('button', { name: 'ذخیره' }).click();
  await expect(stale.getByRole('alert')).toHaveText(
    'این مورد در این فاصله تغییر کرده است. صفحه را دوباره باز کنید و دوباره تلاش کنید.',
  );
  await stale.getByRole('button', { name: 'انصراف' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
}

test("a quota's period and amount are edited; an overlap and a stale version are refused", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/settings/quotas`, realm);
  await page.goto(`${base}/admin/settings/quotas?year=1405`);
  await page.waitForLoadState('networkidle');
  await addQuota(page, { type: 'تیم', owner: 'تیم الف', period: ['ماه', 'آبان'] });
  await expect(page.getByRole('cell', { name: 'آبان ۱۴۰۵', exact: true })).toBeVisible();
  await addQuota(page, { type: 'تیم', owner: 'تیم الف', period: ['ماه', 'دی'] });
  await expect(page.getByRole('cell', { name: 'دی ۱۴۰۵', exact: true })).toBeVisible();

  const form = await editTeamQuota(page, 'آبان ۱۴۰۵');
  await expect(form.getByLabel('نوع دوره')).toHaveValue('month');
  await expect(form.getByLabel('ماه', { exact: true })).toHaveValue('8');
  await expect(form.getByLabel('مبلغ هدف (ریال)')).toHaveValue('5000000000');
  // The owner and the responsible team stay: the API changes only the period and the amount.
  await expect(form.getByLabel('نوع صاحب سهمیه')).toHaveCount(0);
  await expectNoAxeViolations(page);
  await choosePeriod(form, 'ماه', 'آذر');
  await form.getByLabel('مبلغ هدف (ریال)').fill('۷٬۵۰۰٬۰۰۰٬۰۰۰');
  await form.getByRole('button', { name: 'ذخیره' }).click();
  const fresh = page.getByRole('form', { name: 'سهمیهٔ تازه' });
  await expect(fresh.getByRole('status')).toHaveText('سهمیه ذخیره شد.');
  await expect(quotaRow(page, 'آذر ۱۴۰۵')).toContainText('۷٬۵۰۰٬۰۰۰٬۰۰۰');
  await expect(page.getByRole('cell', { name: 'آبان ۱۴۰۵', exact: true })).toHaveCount(0);

  // The winter quarter holds دی, which the team already has.
  const overlap = await editTeamQuota(page, 'آذر ۱۴۰۵');
  await choosePeriod(overlap, 'فصل', 'فصل ۴');
  await overlap.getByRole('button', { name: 'ذخیره' }).click();
  await expect(overlap.getByRole('alert')).toHaveText(
    'این صاحب در همین بازهٔ زمانی سهمیهٔ دیگری دارد.',
  );
  await overlap.getByRole('button', { name: 'انصراف' }).click();
  await staleSaveRefused(page);
});
