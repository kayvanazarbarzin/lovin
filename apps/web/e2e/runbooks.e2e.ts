// T-419 in a real browser against real Keycloak: /admin/system links to every operations runbook;
// a system admin opens one and reads it (Persian steps and commands, from docs/ops/runbooks); a
// user without tenant-wide admin.settings.view gets the forbidden page; an unknown name is a 404.
import type { ChildProcess } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test } from '@playwright/test';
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
} from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
const viewer = { username: 'viewer', password: 'Viewer-pass-2026!' };

/** A profile bound to a global role at tenant scope. */
async function bind(tenant: string, subject: string, username: string, role: string) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, $3, $3, 'local') RETURNING id`,
    [tenant, subject, username],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = $3`,
    [tenant, rows[0]?.id ?? '', role],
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
  const tenant = realm.secrets.tenantId;
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await bind(tenant, await breakGlassSubject(realm), 'breakglass', 'super_admin');
  await bind(tenant, await createRealmUser(realm, viewer), viewer.username, 'viewer');
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'runbooks' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

test('a system admin opens a runbook from /admin/system and reads it', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/system`, realm);
  const section = page.getByRole('region', { name: 'دستورالعمل‌های عملیاتی' });
  await expect(section.getByRole('link')).toHaveCount(9);
  await section.getByRole('link', { name: 'قطع مرکز تلفن (PBX)' }).click();
  await expect(page).toHaveURL(`${base}/admin/system/runbooks/pbx-down`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('قطع مرکز تلفن (PBX)');
  await expect(page.locator('pre')).toContainText('asterisk -rx "core show uptime"');
  await expect(page.locator('pre')).toContainText('## اجرای آزمایشی');
  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);

  const missing = await page.goto(`${base}/admin/system/runbooks/..%2F..%2F.env`);
  expect(missing?.status()).toBe(404);
});

test('a user without the permission gets the forbidden page', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/system/runbooks/break-glass`, realm, viewer);
  await expect(page.getByTestId('forbidden')).toBeVisible();
  await expect(page.locator('pre')).toHaveCount(0);
});
