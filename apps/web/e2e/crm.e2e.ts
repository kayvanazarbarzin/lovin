// T-539 in a real browser against real Keycloak and real Corteza: a sales manager of team A
// creates an account (T-536: type, tier, industry and a Tehran address; a short postal code is
// refused; the list filters by tier and province) and, from it, a contact (phone typed in Persian
// digits); the contact's 360 view shows a call, a case, a deal and a task; a save on a stale page
// shows the "changed by someone else" message; an emptied e-mail is cleared (T-581). A sales agent of team B sees only their own account
// and gets the forbidden page on team A's account and contact. axe finds nothing on list, form and
// detail.
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startDatabase } from './support/api-stack.ts';
import {
  addPerson,
  seedOrganization,
  seedTimeline,
  startCrmApi,
  type Organization,
} from './support/crm-stack.ts';
import {
  createRealmUser,
  signIn,
  startValkey,
  startWeb,
  stopWeb,
  untilHydrated,
  type RealmUser,
} from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let backend: Awaited<ReturnType<typeof startCrmApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let org: Organization;
let managerId: string;
const manager: RealmUser = { username: 'manager1', password: randomBytes(12).toString('hex') };
const agent: RealmUser = { username: 'agent1', password: randomBytes(12).toString('hex') };
/** Team A's records, made by the manager and opened by the agent. */
const made = { account: '', contact: '' };
const STALE =
  'این رکورد را کس دیگری در این فاصله تغییر داده است. صفحه را تازه کنید و دوباره ویرایش کنید.';

test.describe.configure({ mode: 'serial' });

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
  backend = await startCrmApi(pool, realm.keycloakUrl);
  org = await seedOrganization(pool, realm.secrets.tenantId);
  managerId = await addPerson(pool, org, {
    subject: await createRealmUser(realm, manager),
    username: manager.username,
    role: 'sales_manager',
    team: org.teamA,
  });
  await addPerson(pool, org, {
    subject: await createRealmUser(realm, agent),
    username: agent.username,
    role: 'sales_agent',
    team: org.teamB,
  });
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: backend.api.url, name: 'crm' });
});

test.afterAll(async () => {
  stopWeb(web);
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
const idOf = (page: Page) => new URL(page.url()).pathname.split('/').at(-1) ?? '';

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

/** T-536: classification from the tenant's lists and an address in Tehran. */
async function fillAccountDetails(page: Page) {
  await page.getByLabel('تیپ مشتری', { exact: true }).selectOption({ label: 'شرکت خصوصی' });
  await page.getByLabel('رده', { exact: true }).selectOption({ label: 'کلیدی' });
  await expect(page.getByLabel('کشور', { exact: true })).toHaveValue('IR');
  await page.getByLabel('استان', { exact: true }).selectOption({ label: 'تهران' });
  await page.getByLabel('شهر', { exact: true }).fill('تهران');
  await page.getByLabel('کد پستی', { exact: true }).fill('۱۳۱۴۵-۶۷۸۹۰');
  await page.getByLabel('نشانی', { exact: true }).fill('خیابان آزادی، پلاک ۱۲');
}

async function createAccount(page: Page, name: string, details = false) {
  await page.getByRole('link', { name: 'حساب جدید' }).click();
  await page.waitForURL(`${base}/crm/accounts/new`);
  await hydrated(page);
  await untilHydrated(page.getByRole('button', { name: 'ایجاد', exact: true }));
  await page.getByLabel('نام', { exact: true }).fill(name);
  await page
    .getByLabel('صنعت', { exact: true })
    .selectOption({ label: 'نرم‌افزار و فناوری اطلاعات' });
  if (details) await fillAccountDetails(page);
  await expectNoAxeViolations(page);
  await page.getByRole('button', { name: 'ایجاد', exact: true }).click();
  // The first visit of the account page can be slow on a CI runner.
  await page.waitForURL(/\/crm\/accounts\/[0-9a-f-]{36}$/u, { timeout: 60_000 });
  await hydrated(page);
  return idOf(page);
}

test('a manager creates an account and a contact; the 360 view shows four sources', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/accounts`, realm, manager);
  await hydrated(page);
  await expect(page.getByText('حسابی پیدا نشد.')).toBeVisible();
  await expectNoAxeViolations(page);
  made.account = await createAccount(page, 'شركت لاوين', true);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('شرکت لاوین');
  const fields = page.locator('dl');
  for (const text of ['شرکت خصوصی', 'کلیدی', 'نرم‌افزار و فناوری اطلاعات', '1314567890'])
    await expect(fields).toContainText(text);
  await expect(fields.getByText('تهران')).toHaveCount(2);
  const edit = page.getByRole('form', { name: 'ویرایش' });
  await edit.getByLabel('کد پستی', { exact: true }).fill('۱۲۳');
  await edit.getByRole('button', { name: 'ذخیرهٔ تغییرات' }).click();
  await expect(edit.getByRole('alert')).toHaveText('کد پستی ایران باید ده رقم باشد.');
  await expectNoAxeViolations(page);
  await page.getByRole('link', { name: 'افزودن مخاطب به این حساب' }).click();
  await page.waitForURL(`${base}/crm/contacts/new?account=${made.account}`);
  await hydrated(page);
  await untilHydrated(page.getByRole('button', { name: 'ایجاد', exact: true }));
  await page.getByLabel('نام', { exact: true }).fill('علی رضایی');
  await page.getByLabel('تلفن', { exact: true }).fill('۰۹۱۲ ۱۲۳ ۴۵۶۷');
  await page.getByLabel('ایمیل', { exact: true }).fill('ali@example.com');
  await expect(page.getByLabel('حساب', { exact: true })).toHaveValue(made.account);
  await page.getByRole('button', { name: 'ایجاد', exact: true }).click();
  await page.waitForURL(/\/crm\/contacts\/[0-9a-f-]{36}$/u, { timeout: 60_000 });
  made.contact = idOf(page);
  // The first visit of the contact page can be slow on a CI runner.
  await expect(page.getByText('+989121234567')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('link', { name: 'شرکت لاوین' })).toBeVisible();
  await seedTimeline(pool, org, { id: made.contact, agentId: managerId });
  await page.reload();
  await hydrated(page);
  const timeline = page.getByTestId('timeline');
  for (const text of ['تماس', 'پرونده', 'معامله', 'تسک', 'خرابی دستگاه', 'قرارداد سالانه'])
    await expect(timeline).toContainText(text);
  await expectNoAxeViolations(page);
});

test('a save on a page opened before someone else saved shows the conflict', async ({ page }) => {
  test.setTimeout(300_000);
  const url = `${base}/crm/contacts/${made.contact}`;
  await signIn(page, url, realm, manager);
  await hydrated(page);
  const other = await page.context().newPage();
  await other.goto(url);
  await hydrated(other);
  const otherForm = other.getByRole('form', { name: 'ویرایش' });
  await otherForm.getByLabel('نام', { exact: true }).fill('علی رضایی دوم');
  await otherForm.getByRole('button', { name: 'ذخیرهٔ تغییرات' }).click();
  await expect(otherForm.getByRole('status')).toHaveText('تغییرات ذخیره شد.');
  const form = page.getByRole('form', { name: 'ویرایش' });
  await form.getByLabel('ایمیل', { exact: true }).fill('ali.new@example.com');
  await form.getByRole('button', { name: 'ذخیرهٔ تغییرات' }).click();
  await expect(form.getByRole('alert')).toHaveText(STALE);
  await page.goto(`${base}/crm/contacts`);
  await hydrated(page);
  await expect(page.getByRole('table')).toContainText('علی رضایی دوم');
  await expectNoAxeViolations(page);
  // T-536: the account list filters by tier and province and shows the list labels.
  await page.goto(`${base}/crm/accounts`);
  const search = page.getByRole('search');
  await search.getByLabel('رده', { exact: true }).selectOption({ label: 'کلیدی' });
  await search.getByLabel('استان', { exact: true }).selectOption({ label: 'تهران' });
  await search.getByRole('button', { name: 'جست‌وجو' }).click();
  await expect(page).toHaveURL(/tier=key/u);
  await expect(page.getByRole('table')).toContainText('شرکت لاوین');
  await expect(page.getByRole('table')).toContainText('شرکت خصوصی');
  await expectNoAxeViolations(page);
  await search.getByLabel('رده', { exact: true }).selectOption({ label: 'راهبردی' });
  await search.getByRole('button', { name: 'جست‌وجو' }).click();
  await expect(page).toHaveURL(/tier=strategic/u);
  await expect(page.getByText('حسابی پیدا نشد.')).toBeVisible();
});

test('an emptied e-mail is cleared from the contact (T-581)', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/contacts/${made.contact}`, realm, manager);
  await hydrated(page);
  await expect(page.locator('dl')).toContainText('ali@example.com');
  const fresh = page.getByRole('form', { name: 'ویرایش' });
  await fresh.getByLabel('ایمیل', { exact: true }).fill('');
  await fresh.getByRole('button', { name: 'ذخیرهٔ تغییرات' }).click();
  await expect(fresh.getByRole('status')).toHaveText('تغییرات ذخیره شد.');
  await expect(page.locator('dl')).not.toContainText('ali@example.com');
  await expectNoAxeViolations(page);
});

test('a sales agent sees only their own records and is refused team A records', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/accounts`, realm, agent);
  await hydrated(page);
  await createAccount(page, 'حساب تیم ب');
  await page.goto(`${base}/crm/accounts`);
  await hydrated(page);
  await expect(page.getByRole('table')).toContainText('حساب تیم ب');
  await expect(page.getByRole('table')).not.toContainText('شرکت لاوین');
  for (const path of [`accounts/${made.account}`, `contacts/${made.contact}`]) {
    await page.goto(`${base}/crm/${path}`);
    await expect(page.getByTestId('forbidden')).toBeVisible();
  }
  await expectNoAxeViolations(page);
});
