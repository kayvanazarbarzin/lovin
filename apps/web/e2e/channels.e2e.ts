// T-341 in a real browser against real Keycloak and the channels API with a Bot API stand-in: a Bale
// account is created (pending), tested with a recipient and becomes active with its verified
// capabilities; the token is never returned or shown. A user who loses `channels.account.configure`
// gets 403 from the API on the next action even though the page still offers it. axe finds nothing;
// the `notify.bale_account` setting offers the account by name. T-354: a POP3 mail account on
// GreenMail is created in the form, its test lists every protocol step, and it becomes active.
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import AxeBuilder from '@axe-core/playwright';
import { channelRoutes, settingsRoutes } from '@lavin/api';
import { CATALOG, kekFromBytes } from '@lavin/settings';
import {
  disableRyukOnWindows,
  freePort,
  GREENMAIL_PASSWORD,
  startGreenMail,
  type StartedGreenMail,
} from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import { breakGlassSubject, signIn, startValkey, startWeb, stopWeb } from './support/web-stack.ts';

disableRyukOnWindows();
const TOKEN = `${randomBytes(3).readUIntBE(0, 3)}:${randomBytes(20).toString('hex')}`;
const sends: string[] = [];
const MAILBOX = 'support@lavin.test';
let mail: StartedGreenMail;
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let botApi: Server;
let web: ChildProcess;
let base: string;
let profileId = '';

test.describe.configure({ mode: 'serial' });

/** Bot API stand-in: every call succeeds; sendMessage calls are counted. */
async function startBotApi() {
  botApi = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      if (request.url?.endsWith('/sendMessage')) sends.push(request.url);
      const reply = { ok: true, result: { id: 9, username: 'lavin_bot', message_id: 5 } };
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((done) => botApi.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(botApi.address() as AddressInfo).port}`;
}

/** Tenant and break-glass as super_admin (tenant-wide `channels.account.configure`). */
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
  await bindRole(tenant, 'super_admin');
}

async function bindRole(tenant: string, role: string) {
  await pool.query(
    "DELETE FROM auth.role_binding WHERE principal_type = 'user' AND principal_id = $1",
    [profileId],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = $3`,
    [tenant, profileId, role],
  );
}

test.beforeAll(async () => {
  test.setTimeout(900_000);
  const port = await freePort();
  base = `http://localhost:${port}`;
  [realm, valkey, database, mail] = await Promise.all([
    startRealmStack({ LAVIN_WEB_URL: base }),
    startValkey(),
    startDatabase(),
    startGreenMail([MAILBOX]),
  ]);
  pool = new pg.Pool({ ...database.app, max: 4 });
  const options = {
    pool,
    kek: kekFromBytes(randomBytes(32)),
    publicUrl: 'https://channels.lavin.test',
    connection: { baseUrls: { bale: await startBotApi() } },
  };
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    channelRoutes({ ...options, audit }),
    settingsRoutes({ pool, audit, kek: options.kek, definitions: CATALOG }),
  ]);
  await seed(realm.secrets.tenantId);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'channels' });
});

test.afterAll(async () => {
  stopWeb(web);
  botApi?.close();
  await api?.app.close();
  await pool?.end();
  await Promise.all([
    database?.container.stop(),
    realm?.stop(),
    valkey?.container.stop(),
    mail?.stop(),
  ]);
});

const hydrated = (page: Page) => page.waitForLoadState('networkidle');

async function expectNoAxeViolations(page: Page) {
  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

async function createAccount(page: Page) {
  await expect(async () => {
    await page.getByRole('button', { name: 'افزودن حساب' }).click();
    await expect(page.getByRole('form', { name: 'افزودن حساب' })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 120_000 });
  const form = page.getByRole('form', { name: 'افزودن حساب' });
  await form.getByLabel('نام نمایشی').fill('بات فروش');
  await form.getByLabel('توکن بات').fill(TOKEN);
  await form.getByRole('button', { name: 'ذخیرهٔ نسخهٔ تازه' }).click();
  await expect(form.getByRole('status')).toContainText('ذخیره شد');
  await expect(form.getByLabel('توکن بات')).toHaveValue('');
}

test('channels: create Bale account → test → active, token never shown, axe 0', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/channels`, realm);
  await hydrated(page);
  await expect(page.getByText('حسابی تعریف نشده است.')).toBeVisible();
  await expectNoAxeViolations(page);

  await createAccount(page);
  const status = page.getByTestId('channel-status');
  await expect(status).toContainText('هنوز فعال نشده');
  await page.getByRole('button', { name: 'آزمون اتصال' }).click();
  const panel = page.getByRole('form', { name: 'آزمون اتصال بات فروش' });
  await panel.getByLabel('شناسهٔ گفت‌وگوی آزمون (اختیاری)').fill('42');
  await panel.getByRole('button', { name: 'اجرای آزمون' }).click();
  await expect(page.getByTestId('channel-outcome')).toContainText('این نسخه فعال شد');
  await expect(panel.getByTestId('channel-checks').locator('li[data-ok="true"]')).not.toHaveCount(
    0,
  );
  await expect(status).not.toContainText('هنوز فعال نشده');
  await expect(status).toContainText('فعال');
  await expect(page.getByRole('cell', { name: /\btext\b/u }).first()).toBeVisible();
  expect(sends.length).toBeGreaterThan(0);
  expect(await page.content()).not.toContain(TOKEN);
  await expectNoAxeViolations(page);

  await page.goto(`${base}/admin/settings/notify.bale_account`);
  await hydrated(page);
  await page.getByRole('combobox', { name: 'مقدار' }).click();
  await expect(page.getByRole('option', { name: 'بات فروش' })).toBeVisible();
});

test('channels: without channels.account.configure the API refuses the action (403)', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/channels`, realm);
  await hydrated(page);
  await page.getByRole('button', { name: 'ویرایش' }).click();
  const form = page.getByRole('form', { name: 'بات فروش' });
  await form.getByRole('button', { name: 'ذخیرهٔ نسخهٔ تازه' }).click();
  await expect(form.getByRole('status')).toContainText('ذخیره شد');
  await expect(page.getByRole('button', { name: 'آزمون اتصال' })).toBeVisible();

  await bindRole(realm.secrets.tenantId, 'viewer');
  await page.getByRole('button', { name: 'آزمون اتصال' }).click();
  const panel = page.getByRole('form', { name: 'آزمون اتصال بات فروش' });
  await panel.getByRole('button', { name: 'اجرای آزمون' }).click();
  await expect(page.getByTestId('channel-outcome')).toHaveText('به این بخش دسترسی ندارید.');
  const { rows } = await pool.query<{ state: string }>(
    'SELECT state FROM chnl.account_version ORDER BY version',
  );
  expect(rows.map((row) => row.state)).toEqual(['active', 'pending']);
});

async function fillServer(page: Page, legend: string, port: number) {
  const server = page.getByRole('group', { name: legend });
  await server.getByLabel('میزبان').fill(mail.host);
  await server.getByLabel('درگاه').fill(String(port));
  await server.getByLabel('نام کاربری').fill(MAILBOX);
  await server.getByLabel('گذرواژه').fill(GREENMAIL_PASSWORD);
  await server.getByLabel(/TLS مستقیم/u).uncheck();
}

test('channels: a POP3 mail account lists each test step and becomes active (T-354)', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await bindRole(realm.secrets.tenantId, 'super_admin');
  await signIn(page, `${base}/admin/channels`, realm);
  await hydrated(page);
  await page.getByRole('button', { name: 'افزودن حساب' }).click();
  const form = page.getByRole('form', { name: 'افزودن حساب' });
  await form.getByLabel('سرویس').selectOption('email');
  await form.getByLabel('نام نمایشی').fill('ایمیل پشتیبانی');
  await form.getByLabel('نشانی فرستنده').fill(MAILBOX);
  await form.getByLabel('دریافت نامه با').selectOption('pop3');
  await fillServer(page, 'سرور ارسال (SMTP)', mail.smtpPort);
  await fillServer(page, 'سرور دریافت (POP3)', mail.pop3Port);
  await expectNoAxeViolations(page);
  await form.getByRole('button', { name: 'ذخیرهٔ نسخهٔ تازه' }).click();
  await expect(form.getByRole('status')).toContainText('ذخیره شد');
  const passwords = form.locator('input[type="password"]');
  await expect(passwords).toHaveCount(2);
  for (const input of await passwords.all()) await expect(input).toHaveValue('');

  const row = page.getByRole('row', { name: /ایمیل پشتیبانی/u });
  await row.getByRole('button', { name: 'آزمون اتصال' }).click();
  const panel = page.getByRole('form', { name: 'آزمون اتصال ایمیل پشتیبانی' });
  await panel.getByRole('button', { name: 'اجرای آزمون' }).click();
  await expect(page.getByTestId('channel-outcome')).toContainText('این نسخه فعال شد');
  const checks = panel.getByTestId('channel-checks').locator('li');
  await expect(checks).toHaveCount(9);
  await expect(checks.and(page.locator('[data-ok="true"]'))).toHaveCount(9);
  await expect(panel.locator('[data-check="pop3.mailbox"]')).toContainText('POP3 · صندوق نامه');
  await expect(panel.locator('[data-check="pop3.tls"]')).toContainText('بدون رمزنگاری');
  await expectNoAxeViolations(page);
  const { rows } = await pool.query<{ verified: string | null }>(
    "SELECT capabilities->'polling'->>'verified_at' AS verified FROM chnl.account WHERE provider = 'email'",
  );
  expect(rows[0]?.verified).toBeTruthy();
});
