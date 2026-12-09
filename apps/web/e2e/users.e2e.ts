// T-346 in a real browser against real Keycloak: the break-glass super admin finds a user on
// /admin/users, opens their roles, adds "مشاهده‌گر" (no sensitive permission, so no second
// approver) for the whole organization and saves; the binding is stored and shows after a reload.
// axe finds nothing on the roles page.
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { iamRoutes } from '@lavin/api';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test } from '@playwright/test';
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
  api = await startApi(pool, realm.keycloakUrl, (audit) => [iamRoutes({ pool, audit })]);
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
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);

  await page.getByLabel('نقش', { exact: true }).selectOption({ label: 'مشاهده‌گر' });
  await page.getByRole('button', { name: 'افزودن', exact: true }).click();
  await page.getByRole('button', { name: 'ذخیرهٔ نقش‌ها' }).click();
  await expect(page.getByRole('status')).toHaveText('نقش‌ها ذخیره شد.');

  const { rows } = await pool.query<{ key: string; scope_type: string }>(
    `SELECT r.key, b.scope_type::text FROM auth.role_binding b JOIN auth.role r ON r.id = b.role_id
      WHERE b.principal_type = 'user' AND b.principal_id = $1`,
    [userId],
  );
  expect(rows).toEqual([{ key: 'viewer', scope_type: 'tenant' }]);
  await page.reload();
  await expect(page.getByRole('button', { name: 'حذف نقش مشاهده‌گر' })).toBeVisible();
});
