// T-346 in a real browser against real Keycloak: the break-glass super admin finds a user on
// /admin/users, opens their roles, adds "مشاهده‌گر" (no sensitive permission, so no second
// approver) for the whole organization and saves; the binding is stored and shows after a reload.
// axe finds nothing on the roles page. T-347: a local user is created with a temporary password
// and disabled from their page, and an AD group is mapped to a role; axe finds nothing there.
// T-615: a click on "create account" before the page is ready sends nothing and keeps the text, so
// the person's details never reach the address; the search form still works in that moment.
// T-616: what was typed or chosen in that moment reaches the form once the page is ready.
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { iamRoutes } from '@lavin/api';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import {
  breakGlassSubject,
  confirmAction,
  holdScripts,
  signIn,
  startValkey,
  startWeb,
  stopWeb,
  untilHydrated,
} from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let userId: string;

/** Tenant with the break-glass user as super_admin and one local user without roles. */
async function seed(tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local'), ($1, $3, 'e2e.agent', 'کاربر آزمون', 'local')
     RETURNING id`,
    [tenant, await breakGlassSubject(realm), randomUUID()],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'super_admin'`,
    [tenant, rows[0]?.id ?? ''],
  );
  userId = rows[1]?.id ?? '';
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
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    iamRoutes({ pool, audit, directory: realm.directory }),
  ]);
  await seed(realm.secrets.tenantId);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'users' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

test('users: assign a role from the page', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/users`, realm);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('جست‌وجو (نام، نام کاربری یا ایمیل)').fill('e2e.agent');
  await page.getByRole('button', { name: 'جست‌وجو', exact: true }).click();
  await page.getByRole('link', { name: 'کاربر آزمون' }).click();
  await page.waitForURL(`${base}/admin/users/${userId}`);
  await page.waitForLoadState('networkidle');
  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);

  await page.getByLabel('نقش', { exact: true }).selectOption({ label: 'مشاهده‌گر' });
  await page.getByRole('button', { name: 'افزودن', exact: true }).click();
  await page.getByRole('button', { name: 'ذخیرهٔ نقش‌ها' }).click();
  await expect(page.getByText('نقش‌ها ذخیره شد.')).toBeVisible();

  const { rows } = await pool.query<{ key: string; scope_type: string }>(
    `SELECT r.key, b.scope_type::text FROM auth.role_binding b JOIN auth.role r ON r.id = b.role_id
      WHERE b.principal_type = 'user' AND b.principal_id = $1`,
    [userId],
  );
  expect(rows).toEqual([{ key: 'viewer', scope_type: 'tenant' }]);
  await page.reload();
  await expect(page.getByRole('button', { name: 'حذف نقش مشاهده‌گر' })).toBeVisible();
});

test('users: create and disable a local account, map an AD group', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/users/new`, realm);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('نام کاربری (حروف کوچک لاتین، رقم، نقطه، خط تیره)').fill('e2e.local');
  await page.getByLabel('نام', { exact: true }).fill('سارا');
  await page.getByLabel('نام خانوادگی').fill('محلی');
  await page.getByLabel('رمز موقت', { exact: true }).fill('Temporary-Pass-2026');
  await page.getByRole('button', { name: 'ساخت حساب' }).click();
  await page.waitForURL(/\/admin\/users\/[0-9a-f-]{36}\?created=set$/u);
  await expect(page.getByText('حساب ساخته شد. رمز موقت')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page).toHaveTitle(/\S/u);
  const accountPage = await new AxeBuilder({ page }).analyze();
  expect(accountPage.violations.map((entry) => entry.id)).toEqual([]);

  await page.getByRole('button', { name: 'غیرفعال کردن حساب' }).click();
  await confirmAction(page, 'غیرفعال کردن حساب');
  await expect(page.getByText('حساب غیرفعال شد و همهٔ نشست‌هایش بسته شد.')).toBeVisible();
  const profile = await pool.query<{ source: string; status: string }>(
    "SELECT source::text, status::text FROM orgs.user_profile WHERE username = 'e2e.local'",
  );
  expect(profile.rows).toEqual([{ source: 'local', status: 'disabled' }]);

  await page.goto(`${base}/admin/users/groups`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('گروه AD').fill('lavin-sales');
  await page.getByLabel('نقش', { exact: true }).selectOption({ label: 'مشاهده‌گر' });
  await page.getByRole('button', { name: 'افزودن', exact: true }).click();
  await expect(page.getByText('نگاشت اعمال شد.')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'حذف نگاشت lavin-sales' })).toBeVisible();
  await expect(page).toHaveTitle(/\S/u);
  const groupsPage = await new AxeBuilder({ page }).analyze();
  expect(groupsPage.violations.map((entry) => entry.id)).toEqual([]);
});

test('users: a click before the page is ready keeps the form out of the address', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/users`, realm);
  // The second press comes before the inline script's next look at the early text (T-622).
  await page.addInitScript(() => Object.assign(window, { setInterval: () => 0 }));
  const release = await holdScripts(page);
  await page.goto(`${base}/admin/users`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('جست‌وجو (نام، نام کاربری یا ایمیل)').fill('e2e.agent');
  await page.getByRole('button', { name: 'جست‌وجو', exact: true }).click();
  await page.waitForURL(/\/admin\/users\?.*e2e\.agent/u, { waitUntil: 'domcontentloaded' });

  await page.goto(`${base}/admin/users/new`, { waitUntil: 'domcontentloaded' });
  const opened: string[] = [];
  page.on('request', (request) => {
    if (request.isNavigationRequest()) opened.push(request.url());
  });
  const username = page.getByLabel('نام کاربری (حروف کوچک لاتین، رقم، نقطه، خط تیره)');
  await username.fill('e2e.early');
  await page.getByLabel('نام', { exact: true }).fill('سارا');
  await page.getByLabel('نام خانوادگی').fill('زودهنگام');
  await page.getByLabel('رمز موقت', { exact: true }).fill('Temporary-Pass-2026');
  const create = page.getByRole('button', { name: 'ساخت حساب' });
  await create.click();
  release();
  await untilHydrated(create);
  expect(opened).toEqual([]);
  await expect(page).toHaveURL(`${base}/admin/users/new`);
  await expect(username).toHaveValue('e2e.early');
  await create.click();
  await page.waitForURL(/\/admin\/users\/[0-9a-f-]{36}\?created=set$/u, { timeout: 30_000 });
});

test('users: a choice made before the page is ready reaches the form', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/users`, realm);
  const release = await holdScripts(page);
  await page.goto(`${base}/admin/users/new`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('لینک تعیین رمز با ایمیل').check();
  await expect(page.getByLabel('رمز موقت', { exact: true })).toBeVisible();
  release();
  await expect(page.getByLabel('رمز موقت', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('لینک تعیین رمز با ایمیل')).toBeChecked();

  const releaseAgain = await holdScripts(page);
  await page.goto(`${base}/admin/users/groups`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('گروه AD').fill('lavin-early');
  await page.getByLabel('نقش', { exact: true }).selectOption({ label: 'مشاهده‌گر' });
  const add = page.getByRole('button', { name: 'افزودن', exact: true });
  await expect(add).toBeDisabled();
  releaseAgain();
  await add.click({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'حذف نگاشت lavin-early' })).toBeVisible();
});
