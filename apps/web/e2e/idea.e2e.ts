// T-313 in a real browser against real Keycloak and the content + tasks APIs: a brief is saved, an
// idea is saved, a near-duplicate spelling (Arabic ی/ک, no ZWNJ, Latin digit) is flagged with the
// original, the original turns into a card on the content board, and axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { contentRoutes, tasksRoutes } from '@lavin/api';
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

/** Tenant, one unit with its brand, the content board, break-glass as super_admin. */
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
  await pool.query(
    `WITH board AS (INSERT INTO task.board (tenant_id, key, name) VALUES ($1, 'content', 'برد محتوا') RETURNING id)
     INSERT INTO task.board_column (board_id, key, name, position) SELECT id, 'ideas', 'ایده‌ها', 0 FROM board`,
    [tenant],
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
  const engine = { complete: () => Promise.reject(new Error('standalone cards only')) };
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    contentRoutes({ pool, audit }),
    tasksRoutes({ pool, audit, engine }),
  ]);
  await seed(realm.secrets.tenantId);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'idea' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

const hydrated = (page: Page) => page.waitForLoadState('networkidle');

async function expectNoAxeViolations(page: Page) {
  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

/** The submit button turns on only once React holds the text, so input lost before hydration is redone. */
async function fillUntilReady(field: Locator, text: string, submit: Locator) {
  await expect(async () => {
    await field.fill('');
    await field.fill(text);
    await expect(submit).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 120_000 });
}

async function saveIdea(page: Page, body: string) {
  const form = page.getByRole('form', { name: 'ایدهٔ تازه' });
  const submit = form.getByRole('button', { name: 'ثبت ایده' });
  await fillUntilReady(form.getByLabel('متن ایده'), body, submit);
  await form.getByLabel('برچسب‌ها').fill('نوروز، ویدئو');
  await submit.click();
  await expect(form.getByRole('status')).toHaveText('ایده ثبت شد.');
  return form;
}

test('briefs: save a brief, axe 0', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/content/briefs`, realm);
  await hydrated(page);
  await expect(page.getByText('بریفی نیست.')).toBeVisible();
  const form = page.getByRole('form', { name: 'بریف تازه' });
  await expect(async () => {
    await form.getByLabel('عنوان').fill('بریف نوروز');
    await expect(form.getByLabel('عنوان')).toHaveValue('بریف نوروز', { timeout: 1_000 });
    await form.getByLabel('کانال').fill('بله');
    await form.getByLabel('بودجهٔ زمانی (ساعت)').fill('16');
    await form.getByLabel('منابع').fill('گزارش فروش | https://example.com/report');
    await form.getByRole('button', { name: 'ثبت بریف' }).click();
    await expect(form.getByRole('status')).toHaveText('بریف ثبت شد.', { timeout: 5_000 });
  }).toPass({ timeout: 120_000 });
  await expect(page.getByTestId('brief-item')).toContainText('بریف نوروز');
  await expect(page.getByTestId('brief-item')).toContainText('۱۶ ساعت');
  await expectNoAxeViolations(page);
});

test('ideas: near-duplicate flagged, idea → card on the content board, axe 0', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/content/ideas`, realm);
  await hydrated(page);
  await expect(page.getByText('ایده‌ای نیست.')).toBeVisible();
  await expectNoAxeViolations(page);

  await saveIdea(page, 'ویدیوی کوتاه: «۵ نکته» برای مشتری‌های جدید');
  await expect(page.getByTestId('idea-row')).toHaveCount(1);
  await hydrated(page);
  const form = await saveIdea(page, 'ويديوي كوتاه 5 نكته براي مشتري هاي جديد');
  await expect(form.getByTestId('idea-duplicates')).toContainText('ویدیوی کوتاه: «5 نکته»');
  await expect(form.getByTestId('idea-duplicates')).toContainText('۱۰۰٪');
  const rows = page.getByTestId('idea-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('احتمالاً تکراری');
  await expectNoAxeViolations(page);

  const original = rows.filter({ hasNotText: 'احتمالاً تکراری' });
  await original.getByRole('button', { name: 'تبدیل به کار' }).click();
  // The page has two live regions (this one and the batch notice, T-323): match by the message.
  const converted = page
    .getByRole('status')
    .filter({ hasText: 'ایده به کار روی بورد محتوا تبدیل شد.' });
  await expect(converted).toBeVisible();
  await expect(original.getByTestId('idea-status')).toHaveText('تبدیل‌شده به کار');
  await original.getByRole('link', { name: 'دیدن روی بورد محتوا' }).click();
  await expect(page.getByRole('heading', { name: 'برد محتوا' })).toBeVisible();
  await expect(page.getByTestId('task-card').filter({ hasText: 'ویدیوی کوتاه' })).toBeVisible();
});
