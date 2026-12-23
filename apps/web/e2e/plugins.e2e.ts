// T-545 in a real browser against real Keycloak: the break-glass super admin opens /admin/plugins,
// approves the enable request another admin left (the plugin's Keycloak client is written), disables
// the plugin, asks to enable it again with one permission and cannot approve their own request.
// axe finds nothing on the page, with and without a waiting request.
import type { ChildProcess } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { pluginRoutes } from '@lavin/api';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import {
  breakGlassSubject,
  confirmAction,
  signIn,
  startValkey,
  startWeb,
  stopWeb,
} from './support/web-stack.ts';

disableRyukOnWindows();
const PLUGIN = 'acme.lead-sync';
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;

/** Tenant, the break-glass super admin, a second admin's waiting request, and one installed plugin. */
async function seed(tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local'), ($1, $3, 'e2e.second', 'مدیر دوم', 'local')
     RETURNING id`,
    [tenant, await breakGlassSubject(realm), randomUUID()],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'super_admin'`,
    [tenant, rows[0]?.id ?? ''],
  );
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: randomUUID(), alg: 'ES256' };
  const manifest = { name: 'همگام‌سازی سرنخ', permissions: ['crm.lead.view', 'crm.lead.edit'] };
  await pool.query(
    `INSERT INTO conf.plugin (id, version, publisher, publisher_key, image_digest, license, manifest, client_jwk)
     VALUES ($1, '1.0.0', 'acme', $2, $2, 'Apache-2.0', $3, $4)`,
    [PLUGIN, `sha256:${'b'.repeat(64)}`, JSON.stringify(manifest), JSON.stringify(jwk)],
  );
  const payload = { plugin_id: PLUGIN, permissions: ['crm.lead.view', 'crm.lead.edit'] };
  await pool.query(
    `INSERT INTO auth.change_request (tenant_id, kind, payload, requested_by)
     VALUES ($1, 'plugin.enable', $2, $3)`,
    [tenant, JSON.stringify({ ...payload, scope_type: 'tenant', scope_id: null }), rows[1]?.id],
  );
}

const pluginSwitch = async () =>
  (
    await pool.query<{ enabled: boolean; permissions: string[] }>(
      'SELECT enabled, permissions FROM conf.plugin_tenant WHERE plugin_id = $1',
      [PLUGIN],
    )
  ).rows;

async function expectAccessible(page: Page) {
  await page.waitForLoadState('networkidle');
  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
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
    pluginRoutes({ pool, audit, directory: realm.directory }),
  ]);
  await seed(realm.secrets.tenantId);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'plugins' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

test('plugins: approve, disable and ask again from the page', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/plugins`, realm);
  await expect(
    page.getByRole('heading', { name: 'درخواست در انتظار تأیید نفر دوم' }),
  ).toBeVisible();
  await expectAccessible(page);

  await page.getByRole('button', { name: 'تأیید فعال‌سازی همگام‌سازی سرنخ' }).click();
  await expect(page.getByText('افزونه با مجوزهای انتخاب‌شده فعال شد.')).toBeVisible();
  expect(await pluginSwitch()).toEqual([
    { enabled: true, permissions: ['crm.lead.view', 'crm.lead.edit'] },
  ]);
  await expect(page.getByText('تأییدشده برای نسخهٔ')).toContainText('1.0.0');
  await expect(page.getByLabel('crm.lead.edit')).toBeChecked(); // the form starts from the grant

  await page.getByRole('button', { name: 'غیرفعال کردن همگام‌سازی سرنخ' }).click();
  await confirmAction(page, 'غیرفعال کردن');
  await expect(page.getByText('افزونه غیرفعال شد و دسترسی‌اش بسته شد.')).toBeVisible();
  expect(await pluginSwitch()).toEqual([
    { enabled: false, permissions: ['crm.lead.view', 'crm.lead.edit'] },
  ]);

  await page.getByLabel('crm.lead.view').check();
  await page.getByRole('button', { name: 'ثبت درخواست' }).click();
  await expect(page.getByText('درخواست ثبت شد و پس از تأیید نفر دوم اعمال می‌شود.')).toBeVisible();
  await page.reload();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'تأیید فعال‌سازی همگام‌سازی سرنخ' }).click();
  await expect(
    page.getByText('تغییری را که خودتان ثبت کرده‌اید فرد دیگری باید تأیید کند.'),
  ).toBeVisible();
  expect((await pluginSwitch())[0]?.enabled).toBe(false);
});
