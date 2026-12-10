// T-315 in a real browser against real Keycloak and the content API: a draft is created, a mixed
// Persian/English block and a left-to-right block render in the right visual order in the channel
// preview (AT-11 pattern), an over-long text shows the Bale limit warning, a second version is
// compared and rolled back, a comment is posted, and axe finds nothing. T-319: the brandguard
// results of reviewed versions (stored rows; the checks themselves run in the API integration
// test) show each check's reasons on the draft page.
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { contentRoutes } from '@lavin/api';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Locator, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import { breakGlassSubject, signIn, startValkey, startWeb, stopWeb } from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
const unit = randomUUID();

test.describe.configure({ mode: 'serial' });

/** Tenant, one unit with its brand, break-glass as super_admin. */
async function seed(tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  await pool.query(
    "INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'برند لاوین')",
    [tenant, unit],
  );
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local') RETURNING id`,
    [tenant, await breakGlassSubject(realm)],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'super_admin'`,
    [tenant, rows[0]?.id],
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
  api = await startApi(pool, realm.keycloakUrl, (audit) => [contentRoutes({ pool, audit })]);
  await seed(realm.secrets.tenantId);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'draft' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

const hydrated = (page: Page) => page.waitForLoadState('networkidle');

async function expectNoAxeViolations(page: Page) {
  // The layout's title is async metadata; after router.refresh it can land after the content.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

/** Left edge (px) of the first occurrence of `text` inside `root` (AT-11). */
async function leftOf(root: Locator, text: string): Promise<number> {
  return root.evaluate((element, text) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const index = node.textContent?.indexOf(text) ?? -1;
      if (index < 0) continue;
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + text.length);
      return range.getBoundingClientRect().left;
    }
    throw new Error(`"${text}" not found`);
  }, text);
}

const block = (page: Page, number: string) => page.getByRole('group', { name: `بلوک ${number}` });

async function addParagraph(page: Page, number: string, text: string) {
  await page.getByRole('button', { name: 'افزودن بلوک' }).click();
  await block(page, number).getByLabel('متن', { exact: true }).fill(text);
}

async function saveVersion(page: Page, version: string) {
  await page.getByRole('button', { name: 'ذخیرهٔ نسخهٔ تازه' }).click();
  await expect(page.getByText(`نسخهٔ ${version} ذخیره شد.`)).toBeVisible();
}

test('create a draft, then see it in the list; axe 0', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/content/drafts`, realm);
  await hydrated(page);
  await expect(page.getByText('هنوز پیش‌نویسی نیست.')).toBeVisible();
  await expectNoAxeViolations(page);
  const form = page.getByRole('form', { name: 'پیش‌نویس تازه' });
  await expect(async () => {
    await form.getByLabel('عنوان پیش‌نویس').fill('کپشن نوروز');
    await expect(form.getByLabel('عنوان پیش‌نویس')).toHaveValue('کپشن نوروز', { timeout: 1_000 });
  }).toPass({ timeout: 120_000 });
  await form.getByRole('button', { name: 'ساخت پیش‌نویس' }).click();
  await page.waitForURL(/\/content\/drafts\/[0-9a-f-]{36}$/u);
  await expect(page.getByRole('heading', { name: 'کپشن نوروز' })).toBeVisible();
});

/** AT-11 pattern: Persian runs right to left around an isolated English run; an LTR block runs left to right. */
async function expectTextOrder(page: Page) {
  const preview = page.getByTestId('draft-preview');
  const sale = await leftOf(preview, 'فروش');
  const lavin = await leftOf(preview, 'Lavin');
  expect(sale).toBeGreaterThan(lavin);
  expect(lavin).toBeGreaterThan(await leftOf(preview, 'نوروز'));
  expect(lavin).toBeLessThan(await leftOf(preview, 'CRM'));
  expect(await leftOf(preview, 'Sign')).toBeLessThan(await leftOf(preview, 'today'));
  await expect(preview.locator('p').nth(1)).toHaveAttribute('dir', 'ltr');
}

async function expectLimitWarning(page: Page) {
  const warnings = page.getByTestId('draft-warnings');
  await expect(warnings).toBeEmpty();
  await addParagraph(page, '۳', 'ب'.repeat(4100));
  await expect(warnings).toContainText('از سقف ۴٬۰۹۶ نویسهٔ این کانال بیشتر است');
  await expectNoAxeViolations(page);
  await page.getByLabel('کانال', { exact: true }).selectOption({ label: 'ایمیل' });
  await expect(warnings).toBeEmpty();
  await page.getByRole('button', { name: 'حذف بلوک ۳' }).click();
}

async function diffAndRollback(page: Page) {
  await block(page, '۱').getByLabel('متن', { exact: true }).fill('فروش بزرگ Lavin CRM برای نوروز');
  await saveVersion(page, '۳');
  await page.getByRole('button', { name: 'مقایسه' }).click();
  const diff = page.getByTestId('draft-diff');
  await expect(diff.locator('del')).toHaveText('ویژه');
  await expect(diff.locator('ins')).toHaveText('بزرگ');
  await page.getByRole('button', { name: 'بازگشت به نسخهٔ ۲' }).click();
  await expect(page.getByText('نسخهٔ ۴ ذخیره شد.')).toBeVisible();
  await expect(page.getByText('بازگردانده از نسخهٔ ۲')).toBeVisible();
  await expect(page.getByTestId('draft-preview')).toContainText('فروش ویژه');
}

test('mixed text order in the preview, limit warning, diff, rollback, comment; axe 0', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/content/drafts`, realm);
  await page.getByRole('link', { name: 'کپشن نوروز' }).click();
  await hydrated(page);
  await expect(async () => {
    if ((await block(page, '۱').count()) === 0)
      await page.getByRole('button', { name: 'افزودن بلوک' }).click();
    await expect(block(page, '۱')).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 120_000 });
  await block(page, '۱').getByLabel('متن', { exact: true }).fill('فروش ویژه Lavin CRM برای نوروز');
  await addParagraph(page, '۲', 'Sign up today');
  await block(page, '۲').getByLabel('جهت متن').selectOption({ label: 'چپ به راست' });
  await saveVersion(page, '۲');
  await expectTextOrder(page);
  await expectLimitWarning(page);
  await diffAndRollback(page);
  const comment = page.getByRole('form', { name: 'نظر تازه' });
  const send = comment.getByRole('button', { name: 'ثبت نظر' });
  // The rollback refreshes the page; text typed while it re-renders is lost (the button stays
  // disabled), so clear and type again until the button is enabled.
  await expect(async () => {
    await comment.getByLabel('متن نظر').fill('');
    await comment.getByLabel('متن نظر').fill('لطفاً CTA را کوتاه کنید');
    await expect(send).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await send.click();
  await expect(page.getByTestId('draft-comment')).toContainText('لطفاً CTA را کوتاه کنید');
  await expectNoAxeViolations(page);
});

/** Brandguard rows as the worker stores them: v4 failed (forbidden word), v2 passed with a note. */
async function seedBrandguard(draftId: string, tenant: string) {
  const insert = `INSERT INTO cntn.brandguard_check (tenant_id, draft_id, version_number, status, checks)
    VALUES ($1, $2, $3, $4, $5)`;
  const fail = [
    { key: 'tone', status: 'warn', reasons: [{ code: 'tone', detail: 'لحن بیش از حد رسمی است' }] },
    {
      key: 'forbidden_words',
      status: 'fail',
      reasons: [{ code: 'forbidden_word', detail: 'ارزان' }],
    },
    { key: 'claims', status: 'pass', reasons: [] },
  ];
  const pass = [{ key: 'forbidden_words', status: 'pass', reasons: [] }];
  await pool.query(insert, [tenant, draftId, 4, 'fail', JSON.stringify(fail)]);
  await pool.query(insert, [tenant, draftId, 2, 'pass', JSON.stringify(pass)]);
}

test('brandguard reasons of each reviewed version on the draft page; axe 0', async ({ page }) => {
  test.setTimeout(300_000);
  const { rows } = await pool.query<{ id: string }>(
    "SELECT id FROM cntn.draft WHERE title = 'کپشن نوروز'",
  );
  const draftId = String(rows[0]?.id);
  await seedBrandguard(draftId, realm.secrets.tenantId);
  await signIn(page, `${base}/content/drafts/${draftId}`, realm);
  await hydrated(page);
  const panel = page.getByRole('region', { name: 'برندگارد' });
  const versions = panel.getByTestId('brandguard-version');
  const [failed, passed] = [versions.nth(0), versions.nth(1)];
  await expect(failed).toContainText('نسخهٔ ۴ · رد');
  await expect(failed).toContainText('تا رفع موارد ردشده، این نسخه تأیید نمی‌شود.');
  await expect(failed.getByRole('listitem').first()).toContainText('واژه‌های ممنوع · رد');
  await expect(failed).toContainText('واژهٔ ممنوع: ارزان');
  await expect(failed).toContainText('نظر مدل: لحن بیش از حد رسمی است');
  await expect(passed).toContainText('نسخهٔ ۲ · قبول');
  await expectNoAxeViolations(page);
});
