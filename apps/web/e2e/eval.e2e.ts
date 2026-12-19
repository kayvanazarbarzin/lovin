// T-410 in a real browser against real Keycloak: the break-glass user (ai_admin in the tenant)
// creates a golden set, imports a CSV that is refused with its row errors and then a valid one,
// saves a rubric, starts a fixture run with a recorded-answers file and watches it finish with a
// gate verdict (fail-closed: no baseline yet), then labels one item and sees the agreement report.
// The eval-service runner works the run in-process; axe finds nothing on the EVAL pages.
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startEvalStack } from './support/eval-stack.ts';
import {
  breakGlassSubject,
  signIn,
  startValkey,
  startWeb,
  stopWeb,
  untilHydrated,
} from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let backend: Awaited<ReturnType<typeof startEvalStack>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
const unit = randomUUID();

const HEADER = 'key,category,input,expected';
const BROKEN_CSV = `${HEADER}\nc1,پشتیبانی,ساعت کاری پشتیبانی چیست؟,\n`;
const CASES_CSV = [
  HEADER,
  'c1,پشتیبانی,ساعت کاری پشتیبانی چیست؟,ساعت کاری را دقیق بگوید',
  'c2,پشتیبانی,چطور رمز عبورم را عوض کنم؟,مراحل تغییر رمز را بگوید',
  'c3,فروش,قیمت اشتراک سالانه چقدر است؟,به صفحهٔ قیمت ارجاع دهد',
].join('\n');
const ANSWERS = {
  c1: 'پشتیبانی شنبه تا چهارشنبه از ۸ تا ۱۷ پاسخ می‌دهد.',
  c2: 'از بخش حساب کاربری، گزینهٔ تغییر رمز را بزنید.',
  c3: 'قیمت‌ها در صفحهٔ تعرفه‌ها آمده است.',
};

test.describe.configure({ mode: 'serial' });

/** Tenant and unit; the break-glass user's profile is ai_admin tenant-wide. */
async function seed(tenant: string) {
  const { pool } = backend;
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query(
    "INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'پشتیبانی')",
    [tenant, unit],
  );
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local') RETURNING id`,
    [tenant, await breakGlassSubject(realm)],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'ai_admin'`,
    [tenant, rows[0]?.id],
  );
}

test.beforeAll(async () => {
  test.setTimeout(1_200_000);
  const port = await freePort();
  base = `http://localhost:${port}`;
  [realm, valkey] = await Promise.all([startRealmStack({ LAVIN_WEB_URL: base }), startValkey()]);
  backend = await startEvalStack(realm.keycloakUrl);
  await seed(realm.secrets.tenantId);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: backend.apiUrl, name: 'eval' });
});

test.afterAll(async () => {
  stopWeb(web);
  await Promise.all([backend?.stop(), realm?.stop(), valkey?.container.stop()]);
});

/** Waits until the page's client code has loaded (a click before hydration is lost). */
const hydrated = (page: Page) => page.waitForLoadState('networkidle');

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

const csv = (name: string, text: string) => ({
  name,
  mimeType: 'text/csv',
  buffer: Buffer.from(text, 'utf8'),
});

async function createSuite(page: Page) {
  const form = page.getByRole('form', { name: 'مجموعهٔ آزمون تازه' });
  await untilHydrated(form.getByRole('button', { name: 'ساخت مجموعه' }));
  await form.getByLabel('کلید مجموعه').fill('support-faq');
  await form.getByLabel('نام مجموعه').fill('پرسش‌های پشتیبانی');
  await form.getByRole('button', { name: 'ساخت مجموعه' }).click();
  await expect(page).toHaveURL(/\/eval\/suites\/[0-9a-f-]{36}$/u, { timeout: 30_000 });
}

async function importCases(page: Page) {
  const form = page.getByRole('form', { name: 'ورود نسخهٔ تازه از فایل' });
  const file = form.getByLabel('فایل موردها (CSV یا JSON)');
  await file.setInputFiles(csv('broken.csv', BROKEN_CSV));
  await form.getByRole('button', { name: 'ورود فایل' }).click();
  const errors = page.getByTestId('row-errors');
  await expect(errors).toContainText('این مقدار لازم است.');
  await expect(errors.getByRole('row').nth(1)).toContainText('۲');
  await expect(errors).toContainText('expected');
  await file.setInputFiles(csv('cases.csv', CASES_CSV));
  await form.getByRole('button', { name: 'ورود فایل' }).click();
  await expect(page).toHaveURL(/\?version=1$/u, { timeout: 30_000 });
  const cases = page.getByRole('table', { name: 'موردهای نسخهٔ ۱' });
  await expect(cases.getByRole('row')).toHaveCount(4);
}

async function saveRubric(page: Page) {
  const form = page.getByRole('form', { name: 'نسخهٔ تازهٔ روبریک' });
  await form.getByRole('button', { name: 'ذخیرهٔ نسخهٔ تازه' }).click();
  await expect(page.getByTestId('rubric-current')).toHaveText('نسخهٔ ۱ — داورها: انتظار، ایمنی');
}

async function startFixtureRun(page: Page) {
  const form = page.getByRole('form', { name: 'شروع اجرای تازه' });
  await form.getByLabel('فایل پاسخ‌های ضبط‌شده (JSON)').setInputFiles({
    name: 'answers.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(ANSWERS), 'utf8'),
  });
  await form.getByRole('button', { name: 'شروع اجرا' }).click();
  await expect(page).toHaveURL(/\/eval\/runs\/[0-9a-f-]{36}$/u, { timeout: 30_000 });
}

test('suite → import with row errors → fixture run with a gate verdict → one label; axe 0', async ({
  page,
}) => {
  test.setTimeout(600_000);
  await signIn(page, `${base}/eval`, realm);
  await hydrated(page);
  await expectNoAxeViolations(page);
  await createSuite(page);
  await hydrated(page);
  await importCases(page);
  await hydrated(page);
  await saveRubric(page);
  await hydrated(page);
  await expectNoAxeViolations(page);
  await startFixtureRun(page);
  const runUrl = page.url();

  await expect(page.getByTestId('run-status')).toHaveText('تمام‌شده', { timeout: 120_000 });
  await expect(page.getByTestId('run-progress')).toHaveText('۳ انجام‌شده، ۰ ناموفق از ۳');
  await expect(page.getByTestId('gate-verdict')).toHaveText('دروازه: رد');
  await expect(page.getByText('خط مبنای تأییدشده‌ای برای این مجموعه نیست.')).toBeVisible();
  const judges = page.getByRole('table', { name: 'میانگین هر داور در برابر خط مبنا' });
  await expect(judges.getByRole('row', { name: /انتظار/u })).toContainText('۵');
  await hydrated(page);
  await expectNoAxeViolations(page);

  await page.getByRole('link', { name: 'رفتن به صف برچسب‌گذاری' }).click();
  await expect(page).toHaveURL(/\/labels$/u);
  await hydrated(page);
  await expectNoAxeViolations(page);
  const item = page.getByTestId('label-item').filter({ hasText: 'c1' });
  await item.getByLabel('یادداشت').fill('پاسخ درست و کامل است.');
  await item.getByRole('button', { name: 'ثبت برچسب' }).click();
  await expect(item.getByTestId('item-labels')).toHaveText('انتظار: قبول');

  await page.goto(runUrl);
  await expect(page.getByTestId('run-agreement')).toContainText('انتظار');
});
