// T-344 in a real browser against real Keycloak: a system admin changes the Persian nav label
// "خانه" to "صفحه اصلی" on /admin/translations; after a reload the navigation shows the new text
// (no restart, no deploy); "back to default" restores "خانه". axe finds nothing on the page.
import type { ChildProcess } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';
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
  api = await startApi(pool, realm.keycloakUrl, () => []);
  await seed(realm.secrets.tenantId);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'translations' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

const homeCell = (page: Page) => page.getByTestId('text-fa-nav.home');
const navLink = (page: Page, name: string) =>
  page.getByRole('navigation').getByRole('link', { name, exact: true });

async function openHomeRow(page: Page) {
  await page.goto(`${base}/admin/translations?q=nav.home`);
  await page.waitForLoadState('networkidle');
  await expect(homeCell(page)).toBeVisible();
}

test('translations: override a Persian nav label, then back to default', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/translations`, realm);
  await page.waitForLoadState('networkidle');
  await expect(navLink(page, 'خانه')).toBeVisible();
  await openHomeRow(page);
  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);

  await homeCell(page).getByRole('button', { name: 'ویرایش' }).click();
  await page.getByLabel('متن', { exact: true }).fill('صفحه اصلی');
  await page.getByRole('button', { name: 'ذخیره' }).click();
  await expect(page.getByRole('status')).toHaveText(
    'متن ذخیره شد و از بارگذاری بعدی صفحه دیده می‌شود.',
  );

  await page.goto(`${base}/`);
  await expect(navLink(page, 'صفحه اصلی')).toBeVisible();
  await expect(navLink(page, 'خانه')).toHaveCount(0);

  await openHomeRow(page);
  await homeCell(page).getByRole('button', { name: 'بازگشت به پیش‌فرض' }).click();
  await expect(page.getByRole('status')).toHaveText('متن به پیش‌فرض برگشت.');
  await page.goto(`${base}/`);
  await expect(navLink(page, 'خانه')).toBeVisible();
});
