// T-515 in a real browser against real Keycloak and the marketing and content APIs, with
// `feature.marketing.nurture` on: a marketing manager builds a program in the step editor (wait,
// then a send), sees it listed, opens it, adds an exit step and publishes version 2. axe finds
// nothing on either page.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { contentRoutes, marketingRoutes } from '@lavin/api';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import {
  createRealmUser,
  signIn,
  startValkey,
  startWeb,
  stopWeb,
  type RealmUser,
} from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let tenant: string;
let account: string;
const unit = randomUUID();
const manager: RealmUser = { username: 'nurture1', password: randomBytes(12).toString('hex') };

test.describe.configure({ mode: 'serial' });

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function seed(subject: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  await pool.query(
    "INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'برند بهار')",
    [tenant, unit],
  );
  const user = await one(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source,
       business_unit_id) VALUES ($1, $2, $3, $3, 'local', $4) RETURNING id`,
    [tenant, subject, manager.username, unit],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'business_unit', $3 FROM auth.role
      WHERE tenant_id IS NULL AND key = 'marketing_manager'`,
    [tenant, user, unit],
  );
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.marketing.nurture', $1, 'prod', 'true', 1, 'active', $2)`,
    [tenant, user],
  );
  account = await one(
    `INSERT INTO chnl.account (tenant_id, provider, alias, display_name)
     VALUES ($1, 'email', $2, 'خبرنامه') RETURNING id`,
    [tenant, randomUUID()],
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
  tenant = realm.secrets.tenantId;
  await syncDefinitions(pool, CATALOG);
  await seed(await createRealmUser(realm, manager));
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    contentRoutes({ pool, audit }),
    marketingRoutes({ pool, audit, webUrl: base }),
  ]);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'nurture' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([realm?.stop(), valkey?.container.stop(), database?.container.stop()]);
});

const hydrated = (page: Page) => page.waitForLoadState('networkidle');

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

test('a marketer builds a nurture program and publishes a new version', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/marketing/nurture`, realm, manager);
  await hydrated(page);
  const form = page.getByRole('form', { name: 'برنامهٔ تازه' });
  await form.getByLabel('نام برنامه').fill('خوش‌آمد');
  await form.getByLabel('نوع گام تازه').selectOption('send');
  await form.getByRole('button', { name: 'افزودن گام' }).click();
  const send = form.getByRole('group', { name: 'گام ۲' });
  await send.getByLabel('حساب کانال').fill(account);
  await send.getByLabel(/متن پیام/u).fill('به خانوادهٔ ما خوش آمدید');
  await form.getByRole('button', { name: 'ساخت برنامه' }).click();
  const link = page.getByRole('link', { name: 'خوش‌آمد' });
  await expect(link).toBeVisible({ timeout: 30_000 });
  await expectNoAxeViolations(page);
  await link.click();
  await hydrated(page);
  await expect(page.getByText(/نسخهٔ ۱/u)).toBeVisible();
  const editor = page.getByRole('form', { name: 'ویرایش گام‌ها' });
  await expect(editor.getByRole('group')).toHaveCount(2);
  await editor.getByLabel('نوع گام تازه').selectOption('exit');
  await editor.getByRole('button', { name: 'افزودن گام' }).click();
  await editor.getByRole('button', { name: 'انتشار نسخهٔ تازه' }).click();
  await expect(page.getByText(/نسخهٔ ۲/u)).toBeVisible({ timeout: 30_000 });
  await expectNoAxeViolations(page);
});
