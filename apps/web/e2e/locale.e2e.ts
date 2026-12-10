// T-342 in a real browser against real Keycloak: the tenant default (`org.locale` = en) applies to
// a user without a choice (LTR, English header); switching to Persian turns the layout RTL with a
// Persian header, and the choice is kept after signing out and in again; switching back to English
// turns it LTR. axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';
import {
  activateVersion,
  CATALOG,
  insertVersion,
  settingRef,
  syncDefinitions,
} from '@lavin/settings';
import { disableRyukOnWindows, freePort, withClient } from '@lavin/test-kit';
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

/** Tenant with `org.locale` = en, break-glass as super_admin without a language of their own. */
async function seed(tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local') RETURNING id`,
    [tenant, await breakGlassSubject(realm)],
  );
  const userId = rows[0]?.id ?? '';
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'super_admin'`,
    [tenant, userId],
  );
  await syncDefinitions(pool, CATALOG);
  const definition = CATALOG.find((item) => item.key === 'org.locale');
  if (!definition) throw new Error('org.locale missing from the catalog');
  await withClient(database.app, async (tx) => {
    const ref = settingRef(definition, tenant, 'prod');
    const version = await insertVersion(tx, ref, { value: 'en', actorId: userId, status: 'draft' });
    await activateVersion(tx, ref, version.id, { from: 'draft', replaced: 'superseded' });
  });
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
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'locale' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

async function expectLayout(page: Page, locale: 'fa' | 'en') {
  await expect(page.locator('html')).toHaveAttribute('lang', locale);
  await expect(page.locator('html')).toHaveAttribute('dir', locale === 'fa' ? 'rtl' : 'ltr');
  const signOut = locale === 'fa' ? 'خروج' : 'Sign out';
  await expect(page.getByRole('button', { name: signOut })).toBeVisible();
  const home = locale === 'fa' ? 'خانه' : 'Home';
  await expect(page.getByRole('link', { name: home, exact: true })).toBeVisible();
  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

test('locale: tenant default English, switch to Persian, kept after sign-out/in', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/`, realm);
  await page.waitForLoadState('networkidle');
  await expectLayout(page, 'en');
  await expect(page.getByRole('button', { name: 'English' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await expect(async () => {
    await page.getByRole('button', { name: 'فارسی' }).click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl', { timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  await expectLayout(page, 'fa');

  await page.getByRole('button', { name: 'خروج' }).click();
  await page.waitForLoadState('networkidle');
  await signIn(page, `${base}/`, realm);
  await page.waitForLoadState('networkidle');
  await expectLayout(page, 'fa');
  const { rows } = await pool.query('SELECT ui_locale FROM orgs.user_profile');
  expect(rows).toEqual([{ ui_locale: 'fa' }]);

  // An explicit English choice turns the layout back to LTR with an English header.
  await expect(async () => {
    await page.getByRole('button', { name: 'English' }).click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr', { timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  await expectLayout(page, 'en');
  const chosen = await pool.query('SELECT ui_locale FROM orgs.user_profile');
  expect(chosen.rows).toEqual([{ ui_locale: 'en' }]);
});
