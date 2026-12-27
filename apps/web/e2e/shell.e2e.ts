// T-607 in a real browser against real Keycloak: the side navigation in groups, the skip link, the
// phone menu, the Persian not-found and error pages and the warning before unsaved changes are lost.
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { settingsRoutes } from '@lavin/api';
import { CATALOG, kekFromBytes, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import { breakGlassSubject, signIn, startValkey, startWeb, stopWeb } from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;

/** Tenant with the break-glass user as super_admin (tenant-wide admin.settings.change). */
async function seed(tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local') RETURNING id`,
    [tenant, await breakGlassSubject(realm)],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'super_admin'`,
    [tenant, rows[0]?.id ?? ''],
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
  pool = new pg.Pool({ ...database.app, max: 4 });
  const kek = kekFromBytes(randomBytes(32));
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    settingsRoutes({ pool, audit, kek, definitions: CATALOG }),
  ]);
  await seed(realm.secrets.tenantId);
  await syncDefinitions(pool, CATALOG);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'shell' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

async function hydrated(page: Page) {
  await page.waitForLoadState('networkidle');
}

async function expectNoAxeViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((entry) => entry.id)).toEqual([]);
}

/** How far the page itself scrolls sideways; wide content must scroll in its own frame. */
const sidewaysOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const nav = (page: Page) => page.getByRole('navigation', { name: 'ناوبری اصلی' });

test('a long menu opens only the group of the current page', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/settings`, realm);
  await hydrated(page);
  const current = nav(page).getByRole('link', { name: 'تنظیمات سامانه' });
  await expect(current).toHaveAttribute('aria-current', 'page');
  await expect(nav(page).getByRole('link', { name: 'سرنخ‌ها' })).toBeHidden();
  await nav(page).getByText('مشتری و فروش').click();
  await expect(nav(page).getByRole('link', { name: 'سرنخ‌ها' })).toBeVisible();
  await expectNoAxeViolations(page);
});

test('the first Tab stop leads past the menu to the page', async ({ page }) => {
  await signIn(page, `${base}/admin/settings`, realm);
  await hydrated(page);
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'پرش به محتوای صفحه' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(page.locator('#content')).toBeFocused();
});

test('on a phone the menu waits behind a button and the page keeps the width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, `${base}/admin/settings`, realm);
  await hydrated(page);
  await expect(nav(page)).toBeHidden();
  await page.getByRole('button', { name: 'نمایش منو' }).click();
  await expect(nav(page)).toBeVisible();
  await expectNoAxeViolations(page);
  expect(await sidewaysOverflow(page)).toBe(0);
});

test('on a phone a wide table scrolls in its own frame, also with the keyboard', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, `${base}/admin/bpm/decisions`, realm);
  await hydrated(page);
  expect(await sidewaysOverflow(page)).toBe(0);
  await expectNoAxeViolations(page);
  await page.goto(`${base}/admin/settings/org.locale`);
  await hydrated(page);
  const frame = page.locator('div[tabindex="0"]', { has: page.getByRole('table') });
  await expect(frame).toBeVisible();
  await expectNoAxeViolations(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(frame).toHaveCount(0);
});

test('an unknown address says so in Persian and keeps the way back', async ({ page }) => {
  await signIn(page, `${base}/`, realm);
  const response = await page.goto(`${base}/crm/no-such-page`);
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'این صفحه پیدا نشد' })).toBeVisible();
  await page.getByRole('link', { name: 'رفتن به صفحهٔ خانه' }).click();
  await page.waitForURL(`${base}/`);
});

test('a page that failed says so in Persian, and a new try opens it', async ({ page }) => {
  await signIn(page, `${base}/admin/translations`, realm);
  const title = page.getByRole('heading', { level: 1 });
  const opened = String(await title.textContent());
  const { server } = api.app;
  const answers = server.listeners('request') as ((...args: unknown[]) => void)[];
  server.removeAllListeners('request');
  server.on('request', (_request, response) => response.writeHead(503).end());
  await page.reload();
  await expect(title).toHaveText('این صفحه باز نشد');
  await expect(page.getByRole('banner')).toBeVisible();
  server.removeAllListeners('request');
  for (const listener of answers) server.on('request', listener);
  await page.getByRole('button', { name: 'تلاش دوباره' }).click();
  await expect(title).toHaveText(opened);
});

test('leaving an editor with unsaved changes asks first', async ({ page }) => {
  await signIn(page, `${base}/admin/settings/notify.email_account`, realm);
  await hydrated(page);
  await page.getByRole('main').getByRole('textbox').first().fill('نام تازه');
  const asked = page.waitForEvent('dialog');
  const leaving = page.goto(`${base}/`).catch(() => undefined);
  const dialog = await asked;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();
  await leaving;
  await expect(page).toHaveURL(`${base}/admin/settings/notify.email_account`);
});
