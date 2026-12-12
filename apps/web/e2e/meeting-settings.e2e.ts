// T-526 in a real browser against real Keycloak and the settings API: the meeting room policy is
// three ordinary settings with Persian labels — the guest lobby (on by default) and the longest
// internal / customer meeting. An administrator turns the lobby off and sets the customer limit
// with Persian digits; both become active at once. axe finds nothing on the overview or the forms.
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

/** Tenant and break-glass as super_admin; definitions synced so the settings exist. */
async function seed(tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'E2E')", [tenant]);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local') RETURNING id`,
    [tenant, await breakGlassSubject(realm)],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'super_admin'`,
    [tenant, rows[0]?.id],
  );
  await syncDefinitions(pool, CATALOG);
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
  const kek = kekFromBytes(randomBytes(32));
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    settingsRoutes({ pool, audit, kek, definitions: CATALOG }),
  ]);
  await seed(realm.secrets.tenantId);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'meet' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

async function expectNoAxeViolations(page: Page) {
  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

async function activeValue(key: string) {
  const { rows } = await pool.query<{ value: unknown }>(
    "SELECT value FROM conf.value WHERE key = $1 AND status = 'active'",
    [key],
  );
  return rows.map((row) => row.value);
}

/** The saved value as version 1 of the history, active (the form starts afresh from it). */
const savedRow = (page: Page) =>
  page.getByRole('table', { name: 'تاریخچهٔ نسخه‌ها' }).getByRole('row', { name: /^۱ فعال/u });

async function openSetting(page: Page, key: string, label: string) {
  await page.goto(`${base}/admin/settings/${key}`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(label);
}

test('the meeting room policy is edited on the settings forms; axe 0', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/settings`, realm);
  const lobbyLabel = 'اتاق انتظار برای مشتری مهمان در جلسه‌های آنلاین';
  const customerLabel = 'بیشترین مدت جلسهٔ آنلاین با مشتری (دقیقه)';
  for (const label of [lobbyLabel, customerLabel, 'بیشترین مدت جلسهٔ آنلاین داخلی (دقیقه)'])
    await expect(page.getByRole('link', { name: label })).toBeVisible();
  await expectNoAxeViolations(page);

  await openSetting(page, 'meet.guest_lobby', lobbyLabel);
  const lobby = page.getByRole('checkbox', { name: 'فعال باشد' });
  await expect(lobby).toBeChecked();
  await lobby.uncheck();
  await page.getByRole('button', { name: 'ذخیره' }).click();
  await expect(savedRow(page)).toContainText('false');
  await expect(lobby).not.toBeChecked();
  expect(await activeValue('meet.guest_lobby')).toEqual([false]);
  await expectNoAxeViolations(page);

  await openSetting(page, 'meet.max_minutes_customer', customerLabel);
  const minutes = page.getByLabel('مقدار');
  await expect(minutes).toHaveValue('120');
  await minutes.fill('۹۰');
  await page.getByRole('button', { name: 'ذخیره' }).click();
  await expect(savedRow(page)).toContainText('90');
  await expect(minutes).toHaveValue('90');
  expect(await activeValue('meet.max_minutes_customer')).toEqual([90]);
  await expectNoAxeViolations(page);
});
