// T-312 in a real browser against real Keycloak and the content API: the Brand Core editor saves
// two versions, the diff shows the changed fields, the author cannot approve their own version
// and a second user can; a manager creates a brand for a unit without one and renames it (T-312b);
// axe finds nothing on /content/brands.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { contentRoutes } from '@lavin/api';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Locator, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import {
  breakGlassSubject,
  createRealmUser,
  signIn,
  startValkey,
  startWeb,
  stopWeb,
} from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
const unit = randomUUID();
const newUnit = randomUUID();
const brand = randomUUID();
const lead = { username: 'brandlead', password: `${randomBytes(12).toString('hex')}Aa1!` };

test.describe.configure({ mode: 'serial' });

async function addAdmin(tenant: string, input: { subject: string; username: string }) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, $3, $3, 'local') RETURNING id`,
    [tenant, input.subject, input.username],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'super_admin'`,
    [tenant, rows[0]?.id],
  );
}

/** Tenant, a unit with its brand, break-glass and a second realm user, both super_admin. */
async function seed(tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  await pool.query(
    "INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد تازه')",
    [tenant, newUnit],
  );
  await pool.query(
    "INSERT INTO cntn.brand (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $3, 'برند لاوین')",
    [tenant, brand, unit],
  );
  await addAdmin(tenant, { subject: await breakGlassSubject(realm), username: 'breakglass' });
  await addAdmin(tenant, { subject: await createRealmUser(realm, lead), username: lead.username });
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
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'brand' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

/** The page can hydrate late: wait for the client code, then clear before typing (React's value
 * tracker ignores the same text typed again). */
const hydrated = (page: Page) => page.waitForLoadState('networkidle');
async function enter(field: Locator, text: string) {
  await field.fill('');
  await field.fill(text);
}

const editor = (page: Page) => page.getByRole('form', { name: 'ویرایش Brand Core' });
const rows = (page: Page) => page.getByTestId('core-version');
const row = (page: Page, number: string) => rows(page).filter({ hasText: `نسخهٔ ${number}` });

/** Save is enabled only once React holds the change, so input lost before hydration is retyped. */
async function saveVersion(page: Page, input: { tone: string; pillars: string; count: number }) {
  const form = editor(page);
  const save = form.getByRole('button', { name: 'ذخیرهٔ نسخهٔ تازه' });
  await expect(async () => {
    await enter(form.getByLabel('لحن', { exact: true }), input.tone);
    await enter(form.getByLabel('ستون‌های محتوا (Pillar)'), input.pillars);
    await enter(form.getByLabel('رنگ‌ها'), '#1A73E8 آبی اصلی');
    await expect(save).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 120_000 });
  await save.click();
  await expect(page.getByRole('status')).toHaveText('نسخهٔ پیش‌نویس تازه ذخیره شد.');
  await expect(rows(page)).toHaveCount(input.count);
  await expect(save).toBeDisabled();
}

async function expectNoAxeViolations(page: Page) {
  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

/** v1 → v2: only the tone (before/after) and the pillars (one added, one removed) changed. */
async function expectDiff(page: Page) {
  const diff = page.getByTestId('core-diff');
  await expect(diff.getByTestId('core-diff-field')).toHaveCount(2);
  const tone = diff.getByTestId('core-diff-field').filter({ hasText: 'لحن' });
  await expect(tone).toContainText('رسمی');
  await expect(tone).toContainText('گرم و کوتاه');
  const pillars = diff.getByTestId('core-diff-field').filter({ hasText: 'ستون‌های محتوا' });
  await expect(pillars.getByRole('listitem')).toHaveText(['اعتماد', 'نتیجه']);
}

test('brand core: two saved versions, their diff, approval by a second user; axe 0', async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const url = `${base}/content/brands`;
  await signIn(page, url, realm);
  await hydrated(page);
  await expect(page.getByRole('heading', { name: 'برند لاوین' })).toBeVisible();
  await expect(page.getByText('هنوز نسخه‌ای ثبت نشده است.')).toBeVisible();
  await expectNoAxeViolations(page);

  await saveVersion(page, { tone: 'رسمی', pillars: 'آموزش\nنتیجه', count: 1 });
  await saveVersion(page, { tone: 'گرم و کوتاه', pillars: 'آموزش\nاعتماد', count: 2 });
  await expectDiff(page);
  await expectNoAxeViolations(page);

  await row(page, '۲').getByRole('button', { name: 'تأیید و جاری‌سازی' }).click();
  await expect(page.getByRole('status')).toHaveText(
    'تأیید باید به دست کاربری جز نویسندهٔ نسخه انجام شود.',
  );

  const context = await browser.newContext({ locale: 'fa-IR' });
  const second = await context.newPage();
  await signIn(second, url, realm, lead);
  await hydrated(second);
  await row(second, '۲').getByRole('button', { name: 'تأیید و جاری‌سازی' }).click();
  await expect(row(second, '۲').getByTestId('core-version-status')).toHaveText('جاری (تأییدشده)');
  await expectNoAxeViolations(second);
  await context.close();

  const { rows: stored } = await pool.query(
    'SELECT number, status FROM cntn.brand_core_version WHERE brand_id = $1 ORDER BY number',
    [brand],
  );
  expect(stored).toEqual([
    { number: 1, status: 'draft' },
    { number: 2, status: 'approved' },
  ]);
});

test('brand: a manager creates a brand for a unit without one and renames it', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/content/brands`, realm);
  await hydrated(page);
  const create = page.getByRole('form', { name: 'برند تازه' });
  const submit = create.getByRole('button', { name: 'ساخت برند' });
  await expect(create.getByLabel('واحد کسب‌وکار')).toHaveValue(newUnit);
  await expect(async () => {
    await enter(create.getByLabel('نام برند'), 'برند تازه‌کار');
    await expect(submit).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 120_000 });
  await submit.click();
  await expect(page).toHaveURL(/\/content\/brands\?brand=/u);
  await expect(page.getByRole('heading', { name: 'برند تازه‌کار' })).toBeVisible();
  await expect(create).toHaveCount(0);
  await hydrated(page);

  const rename = page.getByRole('form', { name: 'تغییر نام برند' });
  const confirm = rename.getByRole('button', { name: 'تغییر نام' });
  await expect(async () => {
    await enter(rename.getByLabel('نام برند'), 'برند نوآور');
    await expect(confirm).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 120_000 });
  await confirm.click();
  await expect(page.getByRole('status')).toHaveText('نام برند تغییر کرد.');
  await expect(page.getByRole('heading', { name: 'برند نوآور' })).toBeVisible();
  await expectNoAxeViolations(page);
  const { rows: stored } = await pool.query(
    'SELECT name, version FROM cntn.brand WHERE business_unit_id = $1',
    [newUnit],
  );
  expect(stored).toEqual([{ name: 'برند نوآور', version: '2' }]);
});
