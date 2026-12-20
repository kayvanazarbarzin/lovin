// T-582 in a real browser against real Keycloak and the CTI API (no PBX), with `feature.cti.queues`
// on: a system admin opens «صف‌ها و مهارت‌ها» from the navigation, defines queue `support` with
// skill `billing` (pending until a gateway applies it), changes it to `sales` from the queue's row,
// gives agent «مریم کارشناس» (extension 101) two skills with levels, is told on the page that a
// skill comes only once, and sees the saved levels after a reload. The database holds what the
// page showed; axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { ctiRoutes, iamRoutes } from '@lavin/api';
import { CATALOG, kekFromBytes, syncDefinitions } from '@lavin/settings';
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
let agentId: string;
const kek = kekFromBytes(randomBytes(32));
const admin: RealmUser = { username: 'qadmin1', password: randomBytes(12).toString('hex') };

test.describe.configure({ mode: 'serial' });

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

const person = (subject: string, username: string, name: string) =>
  one(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, $3, $4, 'local') RETURNING id`,
    [tenant, subject, username, name],
  );

async function seed(subject: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  const adminId = await person(subject, admin.username, 'مدیر سامانه');
  agentId = await person(randomUUID(), 'agent1', 'مریم کارشناس');
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type)
     SELECT $1, 'user', $2, id, 'tenant' FROM auth.role
      WHERE tenant_id IS NULL AND key = 'system_admin'`,
    [tenant, adminId],
  );
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.cti.queues', $1, 'prod', 'true', 1, 'active', $2)`,
    [tenant, adminId],
  );
  const connection = await one(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port)
     VALUES ($1, 'PBX مرکزی', 'pbx.internal', 5038) RETURNING id`,
    [tenant],
  );
  await pool.query(
    `INSERT INTO call.agent_extension (tenant_id, connection_id, extension, user_id)
     VALUES ($1, $2, '101', $3)`,
    [tenant, connection, agentId],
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
  await seed(await createRealmUser(realm, admin));
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    ctiRoutes({ pool, audit, connections: { kek } }),
    // Only `GET /admin/users?ids=` (agent names) is used: no Keycloak admin client needed.
    iamRoutes({ pool, audit, directory: null }),
  ]);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'cti-queues' });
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

async function defineQueue(page: Page) {
  const form = page.getByRole('form', { name: 'تعریف صف' });
  await form.getByLabel('اتصال PBX').selectOption({ label: 'PBX مرکزی' });
  await form.getByLabel('نام صف در PBX').fill('support');
  await form.getByLabel('مهارت لازم').fill('Billing');
  await form.getByRole('button', { name: 'ذخیرهٔ صف' }).click();
  await expect(form).toContainText('صف support ذخیره شد و تا همگام‌سازی در انتظار است.');
  const row = page.getByRole('table', { name: 'صف‌ها' }).getByRole('row', { name: /support/u });
  await expect(row).toContainText('billing');
  await expect(row).toContainText('در انتظار');
  await expect(row).toContainText('PBX مرکزی');
}

async function changeQueueSkill(page: Page) {
  await page.getByRole('button', { name: 'ویرایش صف support' }).click();
  const form = page.getByRole('form', { name: 'تغییر مهارت صف support' });
  await expect(form.getByLabel('مهارت لازم')).toHaveValue('billing');
  await form.getByLabel('مهارت لازم').fill('sales');
  await form.getByRole('button', { name: 'ذخیرهٔ صف' }).click();
  const row = page.getByRole('table', { name: 'صف‌ها' }).getByRole('row', { name: /support/u });
  await expect(row).toContainText('sales');
  await expect(page.getByRole('form', { name: 'تعریف صف' })).toBeVisible();
}

function skillEditor(page: Page) {
  return page.getByRole('group', { name: 'مهارت‌های مریم کارشناس' });
}

async function setSkill(page: Page, index: number, skill: string, level: string) {
  const editor = skillEditor(page);
  await editor.getByLabel('مهارت', { exact: true }).nth(index).fill(skill);
  await editor.getByLabel('سطح').nth(index).selectOption(level);
}

async function giveAgentSkills(page: Page) {
  const agent = page.getByRole('listitem').filter({ hasText: 'مریم کارشناس' });
  await expect(agent).toContainText('داخلی 101');
  await agent.getByRole('button', { name: 'مهارت‌های مریم کارشناس' }).click();
  const editor = skillEditor(page);
  await expect(editor).toContainText('مهارتی ثبت نشده است.');
  const add = editor.getByRole('button', { name: 'افزودن مهارت' });
  await add.click();
  await add.click();
  await setSkill(page, 0, 'billing', '4');
  await setSkill(page, 1, 'sales', '2');
  await add.click();
  await setSkill(page, 2, 'billing', '1');
  await editor.getByRole('button', { name: 'ذخیرهٔ مهارت‌ها' }).click();
  await expect(editor.getByRole('alert')).toHaveText('هر مهارت فقط یک بار می‌آید.');
  await editor.getByRole('button', { name: 'حذف مهارت billing' }).last().click();
  await editor.getByRole('button', { name: 'ذخیرهٔ مهارت‌ها' }).click();
  await expect(editor).toContainText('مهارت‌های مریم کارشناس ذخیره شد.');
  await expect(editor.getByRole('alert')).toHaveCount(0);
}

/** After a reload the editor shows the saved levels, and the database holds them. */
async function expectSaved(page: Page) {
  await page.reload();
  await hydrated(page);
  await page.getByRole('button', { name: 'مهارت‌های مریم کارشناس' }).click();
  const editor = skillEditor(page);
  await expect(editor.getByLabel('مهارت', { exact: true })).toHaveCount(2);
  await expect(editor.getByLabel('مهارت', { exact: true }).nth(0)).toHaveValue('billing');
  await expect(editor.getByLabel('سطح').nth(0)).toHaveValue('4');
  await expect(editor.getByLabel('مهارت', { exact: true }).nth(1)).toHaveValue('sales');
  await expect(editor.getByLabel('سطح').nth(1)).toHaveValue('2');
  const queues = await pool.query(
    'SELECT name, skill, sync_status, version FROM call.queue WHERE tenant_id = $1',
    [tenant],
  );
  expect(queues.rows).toEqual([
    { name: 'support', skill: 'sales', sync_status: 'pending', version: 2 },
  ]);
  const skills = await pool.query(
    'SELECT skill, level FROM call.agent_skill WHERE tenant_id = $1 AND user_id = $2 ORDER BY skill',
    [tenant, agentId],
  );
  expect(skills.rows).toEqual([
    { skill: 'billing', level: 4 },
    { skill: 'sales', level: 2 },
  ]);
}

test('a system admin sets queue skills and agent skills', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/cti`, realm, admin);
  await hydrated(page);
  await page
    .getByRole('navigation', { name: 'ناوبری اصلی' })
    .getByRole('link', { name: 'صف‌ها و مهارت‌ها' })
    .click();
  await expect(page.getByRole('heading', { name: 'صف‌ها و مهارت‌های مرکز تماس' })).toBeVisible();
  await hydrated(page);
  await expect(page.getByText('هنوز صفی تعریف نشده است.')).toBeVisible();
  await expectNoAxeViolations(page);
  await defineQueue(page);
  await changeQueueSkill(page);
  await giveAgentSkills(page);
  await expectNoAxeViolations(page);
  await expectSaved(page);
});
