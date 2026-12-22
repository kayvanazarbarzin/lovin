// T-540 in a real browser against real Keycloak and real Corteza: a sales manager enters a lead by
// hand, then a second one whose phone is typed in Persian digits; the second shows the duplicate
// warning with a link to the first, is merged into it and the merge is rolled back from the
// history. On the first lead the score reasons come from the active rules, a manual override
// changes the shown score and is audited, the lead is assigned to an agent and its status changes.
// The agent then sees that lead but gets the forbidden page on the merge page. The manager renames
// the second lead (T-593): Arabic letters and outer spaces are normalized by the API, and the page
// header and the list show the new name. T-596: the manager links the first lead to a new account,
// follows the account page's link to that account's leads, sees the account column, and clears
// the filter. T-599: the column's name comes with the list, from the account projection, which a
// projector keeps up here as the worker does. axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import {
  activateVersion,
  CATALOG,
  insertVersion,
  settingRef,
  syncDefinitions,
} from '@lavin/settings';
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
let projector: ReturnType<typeof startProjector> | undefined;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let org: Organization;
let managerId: string;
const manager: RealmUser = { username: 'manager1', password: randomBytes(12).toString('hex') };
const agent: RealmUser = { username: 'agent1', password: randomBytes(12).toString('hex') };
/** The first lead (kept) and the second one (its duplicate). */
const made = { kept: '', duplicate: '' };

test.describe.configure({ mode: 'serial' });

async function activateScoring() {
  const definition = CATALOG.find((item) => item.key === 'crm.lead_scoring');
  if (!definition) throw new Error('scoring setting missing');
  await syncDefinitions(pool, CATALOG);
  const ref = settingRef(definition, org.tenant, 'prod');
  const client = await pool.connect();
  try {
    const value = {
      base: 10,
      rules: [{ field: 'source', equals: 'manual', points: 15 }],
      checks: [{ source: 'manual', status: 'new', expected: 25 }],
    };
    const version = await insertVersion(client, ref, {
      value,
      actorId: managerId,
      status: 'draft',
    });
    await activateVersion(client, ref, version.id, { from: 'draft', replaced: 'superseded' });
  } finally {
    client.release();
  }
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
    team: org.teamA,
  });
  await activateScoring();
  projector = startProjector({
    ...backend.repository,
    pool,
    tenantId: org.tenant,
    entities: ['account'],
    intervalMs: 300,
  });
  const name = 'crm-leads';
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: backend.api.url, name });
});

test.afterAll(async () => {
  stopWeb(web);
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
const idOf = (page: Page) => new URL(page.url()).pathname.split('/').at(-1) ?? '';

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

async function enterLead(page: Page, lead: { name: string; phone: string; email?: string }) {
  await page.goto(`${base}/crm/leads`);
  await page.getByRole('link', { name: 'سرنخ جدید' }).click();
  await page.waitForURL(`${base}/crm/leads/new`);
  await hydrated(page);
  await page.getByLabel('نام و نام خانوادگی', { exact: true }).fill(lead.name);
  await page.getByLabel('تلفن', { exact: true }).fill(lead.phone);
  if (lead.email) await page.getByLabel('ایمیل', { exact: true }).fill(lead.email);
  await page.getByRole('button', { name: 'ایجاد', exact: true }).click();
  await page.waitForURL(/\/crm\/leads\/[0-9a-f-]{36}$/u);
  await hydrated(page);
  return idOf(page);
}

test('a lead typed with Persian digits is flagged as a duplicate, merged and rolled back', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/leads`, realm, manager);
  await hydrated(page);
  await expect(page.getByText('سرنخی پیدا نشد.')).toBeVisible();
  await expectNoAxeViolations(page);
  made.kept = await enterLead(page, { name: 'مریم احمدی', phone: '09121234567' });
  await expect(page.getByRole('heading', { name: 'ممکن است تکراری باشد' })).toHaveCount(0);
  made.duplicate = await enterLead(page, {
    name: 'مريم احمدي',
    phone: '۰۹۱۲ ۱۲۳ ۴۵۶۷',
    email: 'maryam@example.com',
  });
  await expect(page.getByText('+989121234567')).toBeVisible();
  const warning = page.getByRole('region', { name: 'ممکن است تکراری باشد' });
  await expect(warning.getByRole('link', { name: 'مریم احمدی' })).toHaveAttribute(
    'href',
    `/crm/leads/${made.kept}`,
  );
  await expect(warning).toContainText('شباهت ۹۵٪');
  await expectNoAxeViolations(page);
  await warning.getByRole('link', { name: 'ادغام این سرنخ در آن' }).click();
  await page.waitForURL(`${base}/crm/leads/${made.kept}/merge?with=${made.duplicate}`);
  await hydrated(page);
  await expect(page.getByRole('radio', { name: 'maryam@example.com' })).toBeChecked();
  await expectNoAxeViolations(page);
  await page.getByRole('button', { name: 'ادغام', exact: true }).click();
  await page.waitForURL(`${base}/crm/leads/${made.kept}`);
  await hydrated(page);
  await expect(page.locator('dl')).toContainText('maryam@example.com');
  const history = page.getByRole('region', { name: 'تاریخچهٔ ادغام' });
  await expect(history).toContainText('ادغام‌شده');
  await history.getByRole('button', { name: 'برگرداندن ادغام' }).click();
  await expect(history).toContainText('برگردانده‌شده');
  await expect(history.getByRole('button', { name: 'برگرداندن ادغام' })).toHaveCount(0);
  await expectNoAxeViolations(page);
});

test('score reasons, an audited override, assignment and a status change', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/leads/${made.kept}`, realm, manager);
  await hydrated(page);
  const score = page.getByRole('region', { name: 'امتیاز', exact: true });
  // The scoring worker does not run here, so the rules' score stays 0; the reasons are the rules'.
  await expect(score).toContainText('امتیاز پایه: +۱۰');
  await expect(score).toContainText('منبع: ثبت دستی +۱۵');
  await page.getByLabel('امتیاز دستی (۰ تا ۱۰۰؛ خالی برای حذف)').fill('۷۵');
  await page.getByRole('button', { name: 'ثبت امتیاز' }).click();
  await expect(page.getByRole('status')).toHaveText('تغییرات ذخیره شد.');
  await expect(score).toContainText('امتیاز فعلی: ۷۵');
  const audit = await pool.query<{ changes: Record<string, unknown> }>(
    `SELECT changes FROM logs.audit_event
      WHERE tenant_id = $1 AND action = 'crm.lead.edit' AND entity_id = $2 AND actor_id = $3`,
    [org.tenant, made.kept, managerId],
  );
  expect(audit.rows.map((row) => row.changes)).toContainEqual(
    expect.objectContaining({ score_override: 75, score_override_reason: 'sales_review' }),
  );
  await page.getByLabel('واگذاری به', { exact: true }).selectOption({ label: agent.username });
  await page.getByRole('button', { name: 'واگذار کن' }).click();
  await expect(page.locator('dl')).toContainText(agent.username);
  await page.getByLabel('وضعیت', { exact: true }).selectOption({ label: 'تماس گرفته‌شده' });
  await page.getByRole('button', { name: 'ثبت وضعیت' }).click();
  await expect(page.locator('dl')).toContainText('تماس گرفته‌شده');
  await expectNoAxeViolations(page);
});

test('a sales agent sees the lead assigned to them but cannot merge', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/leads`, realm, agent);
  await hydrated(page);
  await expect(page.getByRole('link', { name: 'مریم احمدی' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'سرنخ جدید' })).toBeVisible();
  await expectNoAxeViolations(page);
  await page.goto(`${base}/crm/leads/${made.kept}`);
  await expect(page.getByRole('link', { name: 'ادغام این سرنخ در آن' })).toHaveCount(0);
  await page.goto(`${base}/crm/leads/${made.kept}/merge?with=${made.duplicate}`);
  await expect(page.getByTestId('forbidden')).toHaveText('به این بخش دسترسی ندارید.');
  await expectNoAxeViolations(page);
});

test('a manager renames a lead and the page and the list show the new name', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/leads/${made.duplicate}`, realm, manager);
  await hydrated(page);
  const form = page.getByRole('form', { name: 'نام سرنخ' });
  const save = form.getByRole('button', { name: 'ذخیرهٔ نام' });
  await expect(form.getByLabel('نام و نام خانوادگی', { exact: true })).toHaveValue('مریم احمدی');
  await expect(save).toBeDisabled();
  await form.getByLabel('نام و نام خانوادگی', { exact: true }).fill(' سارا كريمي ');
  await save.click();
  await expect(page.getByRole('status')).toHaveText('تغییرات ذخیره شد.');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('سارا کریمی');
  await expect(form.getByLabel('نام و نام خانوادگی', { exact: true })).toHaveValue('سارا کریمی');
  await expectNoAxeViolations(page);
  await page.goto(`${base}/crm/leads`);
  await expect(page.getByRole('link', { name: 'سارا کریمی' })).toHaveAttribute(
    'href',
    `/crm/leads/${made.duplicate}`,
  );
});

test("the account page lists the account's leads with the account column", async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/accounts`, realm, manager);
  await page.getByRole('link', { name: 'حساب جدید' }).click();
  await page.waitForURL(`${base}/crm/accounts/new`);
  await untilHydrated(page.getByRole('button', { name: 'ایجاد', exact: true }));
  await page.getByLabel('نام', { exact: true }).fill('آریا صنعت');
  await page.getByRole('button', { name: 'ایجاد', exact: true }).click();
  await page.waitForURL(/\/crm\/accounts\/[0-9a-f-]{36}$/u, { timeout: 60_000 });
  const accountId = idOf(page);
  await page.goto(`${base}/crm/leads/${made.kept}`);
  await hydrated(page);
  const form = page.getByRole('form', { name: 'حساب مشتری سرنخ' });
  await form.getByLabel('حساب', { exact: true }).selectOption({ label: 'آریا صنعت' });
  await form.getByRole('button', { name: 'ثبت حساب' }).click();
  await expect(page.getByRole('status')).toHaveText('تغییرات ذخیره شد.');
  await page.goto(`${base}/crm/accounts/${accountId}`);
  await page.getByRole('link', { name: 'سرنخ‌های این حساب' }).click();
  await page.waitForURL(`${base}/crm/leads?account=${accountId}`);
  await expect(page.getByText('سرنخ‌های حساب «آریا صنعت»')).toBeVisible();
  await expect(page.getByRole('link', { name: 'مریم احمدی' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'سارا کریمی' })).toHaveCount(0);
  await expect(page.getByRole('cell').getByRole('link', { name: 'آریا صنعت' })).toHaveAttribute(
    'href',
    `/crm/accounts/${accountId}`,
  );
  await expectNoAxeViolations(page);
  await page.getByRole('link', { name: 'حذف فیلتر' }).click();
  await page.waitForURL(`${base}/crm/leads`);
  await expect(page.getByRole('link', { name: 'سارا کریمی' })).toBeVisible();
});
