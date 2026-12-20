// T-552 in a real browser against real Keycloak, the channels and CTI APIs and a stub plugin that
// answers the adapter contract's `/health` and `/capabilities`: an admin creates a plugin channel
// account (plugin picked from the list, write-only secrets), sees its webhook path and alias, tests
// it and sees it active with the verified capabilities; an unreachable plugin's test shows the
// Persian error and the version stays pending. The same for a PBX plugin connection. A user
// without `channels.account.configure` gets the forbidden page. axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import AxeBuilder from '@axe-core/playwright';
import { channelRoutes, ctiRoutes } from '@lavin/api';
import { kekFromBytes } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Locator, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import { breakGlassSubject, signIn, startValkey, startWeb, stopWeb } from './support/web-stack.ts';

disableRyukOnWindows();
const secret = () => randomBytes(24).toString('base64url');
const SECRETS = [secret(), secret(), secret()];
const [SIGNING = '', WEBHOOK = '', EVENTS = ''] = SECRETS;
/** Declared in the manifests; the stub offers all of them. */
const PLUGINS = [
  { id: 'acme.sms', adapters: { channel: { capabilities: ['text', 'webhook'] } } },
  { id: 'acme.pbx', adapters: { pbx: { capabilities: ['originate', 'hangup'] } } },
  {
    id: 'acme.dark',
    adapters: { channel: { capabilities: ['text'] }, pbx: { capabilities: ['originate'] } },
  },
];
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let stub: Server;
let web: ChildProcess;
let base: string;
let profileId = '';

test.describe.configure({ mode: 'serial' });

/** The plugin's adapter: up, offering every capability its manifest may declare. */
async function startStub() {
  const offered = { channel: ['text', 'webhook', 'media'], pbx: ['originate', 'hangup'] };
  stub = createServer((request, response) => {
    request.resume();
    const route = (request.url ?? '').replace(/^\/adapter\/v1\/[^/]+/u, '');
    const body = route === '/health' ? { up: true } : route === '/capabilities' ? offered : null;
    response
      .writeHead(body ? 200 : 404, { 'content-type': 'application/json' })
      .end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((done) => stub.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
}

/** Installed and enabled for the tenant (as `pnpm plugin:install` and two admins would). */
async function installPlugins(tenant: string) {
  const digest = `sha256:${'c'.repeat(64)}`;
  for (const plugin of PLUGINS) {
    const manifest = { id: plugin.id, name: `Plugin ${plugin.id}`, adapters: plugin.adapters };
    await pool.query(
      `INSERT INTO conf.plugin (id, version, publisher, publisher_key, image_digest, license,
                                manifest, client_jwk)
       VALUES ($1, '1.0.0', 'acme', $2, $2, 'MIT', $3, '{}')`,
      [plugin.id, digest, JSON.stringify(manifest)],
    );
    const role = await pool.query<{ id: string }>(
      "INSERT INTO auth.role (tenant_id, key, name_fa) VALUES ($1, $2, 'x') RETURNING id",
      [tenant, `service.plugin.${plugin.id}`],
    );
    await pool.query(
      `INSERT INTO conf.plugin_tenant (tenant_id, plugin_id, enabled, plugin_version, permissions,
         scope_type, client_id, role_id, requested_by, approved_by, changed_by)
       VALUES ($1, $2, true, '1.0.0', '{}', 'tenant', $3, $4, $5, $6, $6)`,
      [
        tenant,
        plugin.id,
        `plugin.${plugin.id}.${tenant}`,
        role.rows[0]?.id,
        randomUUID(),
        randomUUID(),
      ],
    );
  }
}

async function bindRole(tenant: string, role: string) {
  await pool.query('DELETE FROM auth.role_binding WHERE principal_id = $1', [profileId]);
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type)
     SELECT $1, 'user', $2, id, 'tenant' FROM auth.role WHERE tenant_id IS NULL AND key = $3`,
    [tenant, profileId, role],
  );
}

/** Tenant, the break-glass user as system admin (both configure permissions) and the plugins. */
async function seed(tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local') RETURNING id`,
    [tenant, await breakGlassSubject(realm)],
  );
  profileId = rows[0]?.id ?? '';
  await bindRole(tenant, 'system_admin');
  await installPlugins(tenant);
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
  const stubUrl = await startStub();
  // acme.dark points at a closed port: its tests fail as `unreachable`.
  const pluginAdapterUrl = (id: string) => (id === 'acme.dark' ? 'http://127.0.0.1:1' : stubUrl);
  const kek = kekFromBytes(randomBytes(32));
  const publicUrl = 'https://channels.lavin.test';
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    channelRoutes({ pool, audit, kek, publicUrl, pluginAdapterUrl }),
    ctiRoutes({ pool, audit, connections: { kek, pluginAdapterUrl } }),
  ]);
  await seed(realm.secrets.tenantId);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'plugin-admin' });
});

test.afterAll(async () => {
  stopWeb(web);
  stub?.close();
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

const row = (page: Page, name: string) => page.getByRole('row').filter({ hasText: name });

async function expectNoAxeViolations(page: Page) {
  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

/** Clicks until the form opens: a click before hydration is lost. */
async function openForm(page: Page, button: Locator, name: string) {
  const form = page.getByRole('form', { name });
  await expect(async () => {
    await button.click();
    await expect(form).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 120_000 });
  return form;
}

async function addAccount(page: Page, plugin: string, name: string) {
  const add = page.getByRole('button', { name: 'افزودن حساب' });
  const form = await openForm(page, add, 'افزودن حساب');
  await form.getByLabel('سرویس').selectOption('plugin');
  await form.getByLabel('افزونه', { exact: true }).selectOption(plugin);
  await form.getByLabel('نام نمایشی').fill(name);
  await form.getByLabel('رمز امضا (لاوین ← افزونه)').fill(SIGNING);
  await form.getByLabel('رمز وب‌هوک (افزونه ← لاوین)').fill(WEBHOOK);
  await form.getByRole('button', { name: 'ذخیرهٔ نسخهٔ تازه' }).click();
  await expect(form.getByRole('status')).toContainText('ذخیره شد');
  await expect(form.getByLabel('رمز امضا (لاوین ← افزونه)')).toHaveValue('');
}

async function testAccount(page: Page, name: string) {
  await row(page, name).getByRole('button', { name: 'آزمون اتصال' }).click();
  const panel = page.getByRole('form', { name: `آزمون اتصال ${name}` });
  await expect(panel.getByLabel('شناسهٔ گفت‌وگوی آزمون (اختیاری)')).toHaveCount(0);
  await panel.getByRole('button', { name: 'اجرای آزمون' }).click();
  return panel;
}

const versionStates = async (sql: string, name: string) =>
  (await pool.query<{ state: string }>(sql, [name])).rows.map((item) => item.state);

test('channels: a plugin account is created, tested and active; an unreachable one stays pending', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/channels`, realm);
  await page.waitForLoadState('networkidle');
  await addAccount(page, 'acme.sms', 'پیامک افزونه');
  const account = row(page, 'پیامک افزونه');
  await expect(account.getByTestId('channel-status')).toContainText('هنوز فعال نشده');
  await expect(account).toContainText('/api/v1/channels/plugin/webhook/');
  await expect(account.getByTestId('channel-alias')).toContainText(/نام مستعار:\s*[\w-]{43}/u);

  const panel = await testAccount(page, 'پیامک افزونه');
  await expect(page.getByTestId('channel-outcome')).toContainText('این نسخه فعال شد');
  await expect(panel.getByTestId('channel-checks')).toContainText('قابلیت‌های افزونه');
  await expect(account.getByTestId('channel-status')).not.toContainText('هنوز فعال نشده');
  await expect(account.getByRole('cell', { name: /text, webhook/u })).toBeVisible();

  await addAccount(page, 'acme.dark', 'افزونهٔ خاموش');
  const failed = await testAccount(page, 'افزونهٔ خاموش');
  await expect(page.getByTestId('channel-outcome')).toContainText('این نسخه در انتظار ماند');
  await expect(failed.getByTestId('channel-checks')).toContainText('افزونه در دسترس نیست');
  const sql = `SELECT v.state FROM chnl.account_version v JOIN chnl.account a ON a.id = v.account_id
                WHERE a.display_name = $1 ORDER BY v.version`;
  expect(await versionStates(sql, 'افزونهٔ خاموش')).toEqual(['pending']);
  const content = await page.content();
  for (const value of [SIGNING, WEBHOOK]) expect(content).not.toContain(value);
  await expectNoAxeViolations(page);
});

async function addConnection(page: Page, plugin: string, name: string) {
  const add = page.getByRole('button', { name: 'افزودن PBX' });
  const form = await openForm(page, add, 'افزودن PBX');
  await form.getByLabel('نوع اتصال').selectOption('plugin');
  await expect(form.getByLabel('میزبان AMI')).toHaveCount(0);
  await form.getByLabel('افزونه', { exact: true }).selectOption(plugin);
  await form.getByLabel('نام', { exact: true }).fill(name);
  await form.getByLabel('رمز رویدادها (مشترک با افزونه)').fill(EVENTS);
  await form.getByRole('button', { name: 'ذخیرهٔ نسخهٔ جدید' }).click();
  await expect(form.getByRole('status')).toHaveText(/نسخهٔ ۱ ذخیره شد/u);
  await expect(form.getByLabel('رمز رویدادها (مشترک با افزونه)')).toHaveValue('');
}

test('cti: a plugin PBX connection is created, tested and active; an unreachable one stays pending', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/cti`, realm);
  await expect(page.getByRole('heading', { name: 'اتصال‌های PBX' })).toBeVisible();
  await addConnection(page, 'acme.pbx', 'تلفن ابری');
  const connection = row(page, 'تلفن ابری');
  await expect(connection).toContainText('acme.pbx');
  await connection.getByRole('button', { name: 'آزمون اتصال' }).click();
  await expect(page.getByTestId('cti-outcome')).toHaveText(/آزمون موفق بود/u, { timeout: 30_000 });
  await expect(connection.getByRole('cell', { name: /originate, hangup/u })).toBeVisible();

  await addConnection(page, 'acme.dark', 'تلفن خاموش');
  await row(page, 'تلفن خاموش').getByRole('button', { name: 'آزمون اتصال' }).click();
  const outcome = page.getByTestId('cti-outcome');
  await expect(outcome).toContainText('این نسخه در انتظار ماند', { timeout: 30_000 });
  await expect(outcome).toContainText('افزونه در دسترس نیست');
  const sql = `SELECT v.state FROM call.pbx_connection_version v
                 JOIN call.pbx_connection c ON c.id = v.connection_id
                WHERE c.name = $1 ORDER BY v.version`;
  expect(await versionStates(sql, 'تلفن خاموش')).toEqual(['pending']);
  await expect(page.locator('body')).not.toContainText(EVENTS);
  await expectNoAxeViolations(page);
});

test('without channels.account.configure the admin pages are forbidden', async ({ page }) => {
  await bindRole(realm.secrets.tenantId, 'viewer');
  await signIn(page, `${base}/admin/channels`, realm);
  // In `main`: Next's route announcer is an alert too, there once the page has hydrated (T-575).
  await expect(page.getByRole('main').getByRole('alert')).toHaveText('به این بخش دسترسی ندارید.');
  await page.goto(`${base}/admin/cti`);
  await expect(page.getByRole('main').getByRole('alert')).toHaveText('به این بخش دسترسی ندارید.');
  await expectNoAxeViolations(page);
});
