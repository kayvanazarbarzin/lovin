// T-537 in a real browser against real Keycloak and real Corteza, with the account projection and
// the group consumer running: a sales manager builds a rule group (province = Tehran), previews
// the two matching accounts, saves it and sees the worker fill its members; the account list then
// filters by the group. A manual group takes an account by hand and gives it back. T-583: an
// account whose stored province is outside the list shows on the accounts-to-fix page and leaves
// it once its province is emptied (T-581). axe finds nothing on the list, the editor, the group
// page and the accounts-to-fix page.
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { loadAccess } from '@lavin/authz';
import { startProjector } from '@lavin/crm-adapter';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startDatabase } from './support/api-stack.ts';
import {
  addPerson,
  seedOrganization,
  startCrmApi,
  type Organization,
} from './support/crm-stack.ts';
import { startGroupWorker } from './support/group-worker.ts';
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
let backend: Awaited<ReturnType<typeof startCrmApi>>;
let projector: ReturnType<typeof startProjector> | undefined;
let worker: ReturnType<typeof startGroupWorker> | undefined;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let org: Organization;
let owner: { subject: string; id: string };
const manager: RealmUser = { username: 'manager1', password: randomBytes(12).toString('hex') };
const ACCOUNTS = [
  { name: 'پارس داده', province: 'tehran' },
  { name: 'آریا صنعت', province: 'tehran' },
  { name: 'شیراز تجارت', province: 'fars' },
];

test.describe.configure({ mode: 'serial' });

/** The three accounts, made in the CRM directly (account pages are T-539's test). */
async function seedAccounts(subject: string, ownerUserId: string) {
  const access = await loadAccess(pool, {
    kind: 'user',
    groups: [],
    subject,
    tenantId: org.tenant,
  });
  for (const account of ACCOUNTS) {
    const fields = { title: account.name, country: 'IR', province: account.province };
    const owner = { teamId: org.teamA, businessUnitId: org.unit, ownerUserId };
    if (!(await backend.repository.crm.create(access, 'account', fields, owner)))
      throw new Error('account not created');
  }
  // The preview and the groups read the projection, so the test starts once it holds them.
  await expect(async () => {
    const { rows } = await pool.query<{ count: string }>(
      "SELECT count(*) FROM sale.crm_record WHERE tenant_id = $1 AND entity = 'account'",
      [org.tenant],
    );
    expect(Number(rows[0]?.count)).toBe(ACCOUNTS.length);
  }).toPass({ timeout: 60_000 });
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
  backend = await startCrmApi(pool, realm.keycloakUrl);
  org = await seedOrganization(pool, realm.secrets.tenantId);
  const subject = await createRealmUser(realm, manager);
  const managerId = await addPerson(pool, org, {
    subject,
    username: manager.username,
    role: 'sales_manager',
    team: org.teamA,
  });
  owner = { subject, id: managerId };
  projector = startProjector({
    ...backend.repository,
    pool,
    tenantId: org.tenant,
    entities: ['account'],
    intervalMs: 300,
  });
  worker = startGroupWorker(pool, org.tenant);
  await seedAccounts(subject, managerId);
  const name = 'crm-groups';
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: backend.api.url, name });
});

test.afterAll(async () => {
  stopWeb(web);
  await worker?.stop();
  await projector?.stop();
  await backend?.api.app.close();
  await pool?.end();
  await Promise.all([
    database?.container.stop(),
    backend?.corteza.stop(),
    realm?.stop(),
    valkey?.container.stop(),
  ]);
});

const hydrated = (page: Page) => page.waitForLoadState('networkidle');
const membersTable = (page: Page) => page.getByRole('table', { name: 'اعضای گروه' });

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

/** T-583: an account written past the rules, as before T-536 or through the pre-T-581 422 bug. */
async function seedBadAccount(name: string) {
  const access = await loadAccess(pool, {
    kind: 'user',
    groups: [],
    subject: owner.subject,
    tenantId: org.tenant,
  });
  const fields = { title: name, country: 'IR', province: 'تهران' };
  const placed = { teamId: org.teamA, businessUnitId: org.unit, ownerUserId: owner.id };
  if (!(await backend.repository.crm.create(access, 'account', fields, placed)))
    throw new Error('account not created');
}

async function startGroup(page: Page, group: { name: string; key: string }) {
  await page.goto(`${base}/crm/groups`);
  await page.getByRole('link', { name: 'گروه جدید' }).click();
  await page.waitForURL(`${base}/crm/groups/new`);
  await hydrated(page);
  await page.getByLabel('نام گروه').fill(group.name);
  await page.getByLabel('شناسهٔ گروه').fill(group.key);
}

async function saveGroup(page: Page) {
  await page.getByRole('button', { name: 'ایجاد', exact: true }).click();
  await page.waitForURL(/\/crm\/groups\/[0-9a-f-]{36}$/u);
  await hydrated(page);
}

test('a rule group previews, saves, fills its members and filters the account list', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/groups`, realm, manager);
  await hydrated(page);
  await expect(page.getByText('هنوز گروهی ساخته نشده است.')).toBeVisible();
  await expectNoAxeViolations(page);
  await startGroup(page, { name: 'مشتریان تهران', key: 'tehran' });
  await page.getByLabel('مقدارها', { exact: true }).selectOption({ label: 'تهران' });
  await page.getByRole('button', { name: 'پیش‌نمایش اعضا' }).click();
  await expect(page.getByText('۲ حساب با این قاعده جور است.')).toBeVisible();
  const preview = page.getByRole('list', { name: 'نمونهٔ حساب‌های جور با قاعده' });
  await expect(preview.getByRole('listitem')).toHaveText(['آریا صنعت', 'پارس داده']);
  await expectNoAxeViolations(page);
  await saveGroup(page);
  // The worker applies the new group; the page shows the members once it has. An account's own
  // change event can add it to the group before the group's event records the computed version,
  // so the «updating» notice may still be there when the first member shows (T-586).
  await expect(async () => {
    await page.reload();
    await expect(membersTable(page)).toContainText('پارس داده', { timeout: 2_000 });
    await expect(page.getByText('در حال به‌روزرسانی')).toHaveCount(0, { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await expect(membersTable(page)).toContainText('آریا صنعت');
  await expect(membersTable(page)).not.toContainText('شیراز تجارت');
  await expectNoAxeViolations(page);
  await page.goto(`${base}/crm/accounts`);
  await page.getByLabel('گروه مشتری', { exact: true }).selectOption({ label: 'مشتریان تهران' });
  await page.getByRole('button', { name: 'جست‌وجو' }).click();
  await page.waitForURL(/group=tehran/u);
  const accounts = page.getByRole('table', { name: 'حساب‌های مشتری' });
  await expect(accounts).toContainText('پارس داده');
  await expect(accounts).toContainText('آریا صنعت');
  await expect(accounts).not.toContainText('شیراز تجارت');
});

test('a manual group takes an account by hand and gives it back', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/groups`, realm, manager);
  await hydrated(page);
  await startGroup(page, { name: 'مشتریان ویژه', key: 'vip' });
  await page.getByLabel('نوع گروه').selectOption({ label: 'دستی' });
  await expect(page.getByRole('group', { name: 'مجموعهٔ شرط ۱' })).toHaveCount(0);
  await saveGroup(page);
  await expect(page.getByText('حسابی در این فهرست نیست.')).toBeVisible();
  await page.getByLabel('حساب مشتری', { exact: true }).selectOption({ label: 'شیراز تجارت' });
  await page.getByRole('button', { name: 'افزودن حساب به گروه' }).click();
  const row = membersTable(page).getByRole('row', { name: /شیراز تجارت/u });
  await expect(row).toContainText('افزوده‌شده با دست');
  await expectNoAxeViolations(page);
  await row.getByRole('button', { name: 'برداشتن شیراز تجارت از گروه' }).click();
  await expect(page.getByText('حسابی در این فهرست نیست.')).toBeVisible();
  await page.goto(`${base}/crm/groups`);
  await expect(page.getByRole('row', { name: /مشتریان تهران/u })).toContainText('۲');
  await expectNoAxeViolations(page);
});

test('an account with an out-of-list province is listed to fix and leaves once emptied', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await seedBadAccount('سپهر بازرگانی');
  await signIn(page, `${base}/crm/accounts`, realm, manager);
  await hydrated(page);
  await page.getByRole('link', { name: 'حساب‌های نیازمند اصلاح' }).click();
  await page.waitForURL(`${base}/crm/accounts/problems`);
  const table = page.getByTestId('account-problems');
  // The page reads the projection, which follows the CRM within a second or so.
  await expect(async () => {
    await page.reload();
    await expect(table).toContainText('سپهر بازرگانی', { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(table).toContainText('برای ایران، استان را از فهرست انتخاب کنید.');
  await expectNoAxeViolations(page);
  await table.getByRole('link', { name: 'سپهر بازرگانی' }).click();
  await page.waitForURL(/\/crm\/accounts\/[0-9a-f-]{36}$/u);
  await hydrated(page);
  const edit = page.getByRole('form', { name: 'ویرایش' });
  await edit.getByLabel('استان', { exact: true }).selectOption({ label: 'انتخاب نشده' });
  await edit.getByRole('button', { name: 'ذخیرهٔ تغییرات' }).click();
  await expect(edit.getByRole('status')).toHaveText('تغییرات ذخیره شد.');
  await expect(async () => {
    await page.goto(`${base}/crm/accounts/problems`);
    await expect(page.getByText('حسابی با دادهٔ نامعتبر پیدا نشد.')).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 30_000 });
  await expectNoAxeViolations(page);
});
