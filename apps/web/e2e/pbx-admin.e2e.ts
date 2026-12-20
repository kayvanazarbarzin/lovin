// T-219 in a real browser: signed in through the `lavin` realm as a system admin, the admin adds a
// second PBX against the Asterisk test PBX, the connection test runs in a real cti-gateway runtime
// and passes, and after enabling it the live status turns `connected`. A new version with a wrong
// secret fails its test and the connection stays connected on the previous version (AT-14). The
// AMI secret is never shown. T-530: a Grandstream UCM connection (against the UCM stand-in) takes
// its own address fields, passes the gateway test and turns `connected` over the UCM API. Without
// the permission the page shows the forbidden message. axe.
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { ctiRoutes } from '@lavin/api';
import { startCtiRuntime } from '@lavin/cti-gateway';
import { CATALOG, kekFromBytes, syncDefinitions } from '@lavin/settings';
import {
  disableRyukOnWindows,
  freePort,
  startTestPbx,
  startUcmStandIn,
  type StartedTestPbx,
  type UcmStandIn,
} from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import { breakGlassSubject, signIn, startValkey, startWeb, stopWeb } from './support/web-stack.ts';

disableRyukOnWindows();
const kek = kekFromBytes(randomBytes(32));
let realm: RealmStack;
let pbx: StartedTestPbx;
let ucm: UcmStandIn;
const UCM_EVENTS = { username: 'lavinevents', secret: randomBytes(12).toString('base64url') };
let pool: pg.Pool;
let stopBackend: () => Promise<void>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let userId: string;

test.describe.configure({ mode: 'serial' });

/** Tenant, the break-glass user as system admin, and an existing first PBX. */
async function seedTenant(tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local') RETURNING id`,
    [tenant, await breakGlassSubject(realm)],
  );
  userId = rows[0]?.id ?? '';
  await bindRole(tenant, 'system_admin');
  await pool.query(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port, tls)
     VALUES ($1, 'PBX-1', 'pbx-1.example', 5038, false)`,
    [tenant],
  );
}

async function bindRole(tenant: string, role: string) {
  await pool.query('DELETE FROM auth.role_binding WHERE principal_id = $1', [userId]);
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type)
     SELECT $1, 'user', $2, id, 'tenant' FROM auth.role WHERE tenant_id IS NULL AND key = $3`,
    [tenant, userId, role],
  );
}

async function startBackend(keycloakUrl: string) {
  const database = await startDatabase();
  pool = new pg.Pool({ ...database.app, max: 8 });
  await syncDefinitions(pool, CATALOG);
  const runtime = startCtiRuntime({ pool, kek, pollMs: 300, testPollMs: 100, onError: () => {} });
  const api = await startApi(pool, keycloakUrl, (audit) => [
    ctiRoutes({ pool, audit, connections: { kek } }),
  ]);
  stopBackend = async () => {
    await api.app.close();
    await runtime.stop();
    await pool.end();
    await database.container.stop();
  };
  return api.url;
}

test.beforeAll(async () => {
  test.setTimeout(1_200_000);
  const port = await freePort();
  base = `http://localhost:${port}`;
  [realm, valkey, pbx, ucm] = await Promise.all([
    startRealmStack({ LAVIN_WEB_URL: base }),
    startValkey(),
    startTestPbx(),
    startUcmStandIn({ [UCM_EVENTS.username]: UCM_EVENTS.secret }),
  ]);
  const apiUrl = await startBackend(realm.keycloakUrl);
  await seedTenant(realm.secrets.tenantId);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl, name: 'pbx-admin' });
});

test.afterAll(async () => {
  stopWeb(web);
  await Promise.all([
    stopBackend?.(),
    realm?.stop(),
    valkey?.container.stop(),
    pbx?.stop(),
    ucm?.close(),
  ]);
});

const row = (page: Page, name: string) => page.getByRole('row').filter({ hasText: name });

/** Clicks until the form opens: a click before hydration is lost. */
async function openForm(page: Page, button: ReturnType<Page['getByRole']>, name: string) {
  const form = page.getByRole('form', { name });
  await expect(async () => {
    await button.click();
    await expect(form).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  return form;
}

async function fillEndpoint(form: ReturnType<Page['getByRole']>) {
  await form.getByLabel('میزبان AMI').fill(pbx.host);
  await form.getByLabel('درگاه AMI').fill(String(pbx.port));
  await form.getByLabel('اتصال رمزگذاری‌شده (TLS)').uncheck();
}

test('admin adds a second PBX, the test passes and the status turns connected', async ({
  page,
}) => {
  await signIn(page, `${base}/admin/cti`, realm);
  await expect(page.getByRole('heading', { name: 'اتصال‌های PBX' })).toBeVisible();
  await expect(row(page, 'PBX-1')).toBeVisible();

  const add = page.getByRole('button', { name: 'افزودن PBX' });
  const form = await openForm(page, add, 'افزودن PBX');
  await form.getByLabel('نام', { exact: true }).fill('PBX-2');
  await fillEndpoint(form);
  await form.getByLabel('نام کاربری حساب رویداد (فقط‌خواندنی)').fill(pbx.events.username);
  await form.getByLabel('رمز حساب رویداد').fill(pbx.events.secret);
  await form.getByRole('button', { name: 'ذخیرهٔ نسخهٔ جدید' }).click();
  await expect(form.getByRole('status')).toHaveText(/نسخهٔ ۱ ذخیره شد/u);
  await expect(form.getByLabel('رمز حساب رویداد')).toHaveValue('');

  await row(page, 'PBX-2').getByRole('button', { name: 'آزمون اتصال' }).click();
  await expect(page.getByTestId('cti-outcome')).toHaveText(/آزمون موفق بود/u, { timeout: 30_000 });
  await row(page, 'PBX-2').getByRole('button', { name: 'فعال‌سازی' }).click();
  await expect(row(page, 'PBX-2').locator('[data-status]')).toHaveText('متصل', { timeout: 30_000 });
  await expect(page.locator('body')).not.toContainText(pbx.events.secret);

  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test('a failing test keeps the previous version connected', async ({ page }) => {
  await signIn(page, `${base}/admin/cti`, realm);
  const edit = row(page, 'PBX-2').getByRole('button', { name: 'ویرایش' });
  const form = await openForm(page, edit, 'PBX-2');
  await form.getByLabel('نام کاربری حساب رویداد (فقط‌خواندنی)').fill(pbx.events.username);
  await form.getByLabel('رمز حساب رویداد').fill('wrong-secret');
  await form.getByRole('button', { name: 'ذخیرهٔ نسخهٔ جدید' }).click();
  await expect(form.getByRole('status')).toHaveText(/نسخهٔ ۲ ذخیره شد/u);

  await row(page, 'PBX-2').getByRole('button', { name: 'آزمون اتصال' }).click();
  await expect(page.getByTestId('cti-outcome')).toHaveText(
    /نسخهٔ ۲ ناموفق بود؛ پیکربندی فعال تغییری نکرد/u,
    { timeout: 30_000 },
  );
  await expect(row(page, 'PBX-2').locator('[data-status]')).toHaveText('متصل');
  const { rows } = await pool.query<{ config_version: number; status: string }>(
    "SELECT config_version, status FROM call.pbx_connection WHERE name = 'PBX-2'",
  );
  expect(rows[0]).toEqual({ config_version: 1, status: 'connected' });
});

test('admin adds a Grandstream UCM: its own fields, the test passes, it connects', async ({
  page,
}) => {
  await signIn(page, `${base}/admin/cti`, realm);
  const add = page.getByRole('button', { name: 'افزودن PBX' });
  const form = await openForm(page, add, 'افزودن PBX');
  await form.getByLabel('نوع اتصال').selectOption('ucm');
  await expect(form.getByLabel('درگاه API (پیش‌فرض ۸۰۸۹)')).toHaveValue('8089');
  await expect(form.getByText(/Integrations › API Configuration/u)).toBeVisible();
  await expect(form.getByLabel('contextهای ورودی (با ویرگول جدا کنید)')).toHaveCount(0);
  await form.getByLabel('نام', { exact: true }).fill('UCM-1');
  await form.getByLabel('نشانی UCM').fill('127.0.0.1');
  await form.getByLabel('درگاه API (پیش‌فرض ۸۰۸۹)').fill(String(ucm.port()));
  await form.getByLabel('اتصال رمزگذاری‌شده (TLS)').uncheck();
  await form.getByLabel('نام کاربری حساب رویداد (فقط‌خواندنی)').fill(UCM_EVENTS.username);
  await form.getByLabel('رمز حساب رویداد').fill(UCM_EVENTS.secret);
  await form.getByRole('button', { name: 'ذخیرهٔ نسخهٔ جدید' }).click();
  await expect(form.getByRole('status')).toHaveText(/نسخهٔ ۱ ذخیره شد/u);

  await row(page, 'UCM-1').getByRole('button', { name: 'آزمون اتصال' }).click();
  await expect(page.getByTestId('cti-outcome')).toHaveText(/آزمون موفق بود/u, { timeout: 30_000 });
  await row(page, 'UCM-1').getByRole('button', { name: 'فعال‌سازی' }).click();
  await expect(row(page, 'UCM-1').locator('[data-status]')).toHaveText('متصل', { timeout: 30_000 });
  await expect(row(page, 'UCM-1')).toContainText('Grandstream UCM');
  expect(ucm.subscribers()).toBe(1);
  await expect(page.locator('body')).not.toContainText(UCM_EVENTS.secret);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test('without the permission the page refuses', async ({ page }) => {
  await bindRole(realm.secrets.tenantId, 'cti_operator');
  await signIn(page, `${base}/admin/cti`, realm);
  // In `main`: Next's route announcer is an alert too, there once the page has hydrated (T-575).
  await expect(page.getByRole('main').getByRole('alert')).toHaveText('به این بخش دسترسی ندارید.');
  await expect(page.getByRole('link', { name: 'اتصال‌های تلفنی (PBX)' })).toHaveCount(0);
});
