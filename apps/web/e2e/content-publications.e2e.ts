// T-572 in a real browser against real Keycloak and the content + channels API: on a draft whose
// review is scheduled, a marketing manager adds a Bale target — first with a time before the
// review's (the API refuses it in Persian), then with its own later time — changes that time and
// clears it again; a Rubika target the worker handed over for manual posting shows its bundle text
// and manual card, refuses a plain http evidence link and is published by an https one. A brand
// approver sees the targets without any form. axe finds nothing on either page.
// T-604: the manager (`marketing.analytics.view`) reads the Rubika target's metrics as the worker
// stored them — known numbers with their source, unknown ones in words; the approver sees none.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { channelRoutes, contentRoutes, marketingRoutes } from '@lavin/api';
import { fromJalali, jalaliOf, TEHRAN } from '@lavin/i18n';
import { kekFromBytes } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Locator, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import { addPerson, seedOrganization, type Organization } from './support/crm-stack.ts';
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
let org: Organization;
const manager: RealmUser = { username: 'pubmgr1', password: randomBytes(12).toString('hex') };
const approver: RealmUser = { username: 'pubview1', password: randomBytes(12).toString('hex') };
const ids = {
  draft: randomUUID(),
  review: randomUUID(),
  bale: randomUUID(),
  rubika: randomUUID(),
  board: randomUUID(),
  card: randomUUID(),
  manual: randomUUID(),
};
const DAY_MS = 86_400_000;
/** The review's Jalali day (ten days ahead, Tehran) and the day after it. */
const reviewDay = jalaliOf(new Date(Date.now() + 10 * DAY_MS), TEHRAN);
const nextDay = jalaliOf(new Date(Date.now() + 11 * DAY_MS), TEHRAN);
const at = ({ year, month, day }: typeof reviewDay, hour: number) =>
  fromJalali({ year, month, day, hour, minute: 0 }, TEHRAN).toISOString();
const reviewAt = at(reviewDay, 10);
const pad = (value: number) => String(value).padStart(2, '0');
const dayText = (day: typeof reviewDay) => `${day.year}/${pad(day.month)}/${pad(day.day)}`;
const BUNDLE = 'نوروز مبارک؛ تخفیف ویژه تا پایان فروردین';

test.describe.configure({ mode: 'serial' });

async function seedDraft(managerId: string) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'برند لاوین')
     RETURNING id`,
    [org.tenant, org.unit],
  );
  await pool.query(
    `INSERT INTO cntn.draft (id, tenant_id, business_unit_id, brand_id, format, title, owner_id)
     VALUES ($1, $2, $3, $4, 'caption', 'پست نوروز', $5)`,
    [ids.draft, org.tenant, org.unit, rows[0]?.id, managerId],
  );
  const body = { blocks: [{ type: 'paragraph', dir: 'auto', text: BUNDLE, asset_id: null }] };
  await pool.query(
    `INSERT INTO cntn.draft_version (draft_id, number, tenant_id, body, created_by)
     VALUES ($1, 1, $2, $3, $4)`,
    [ids.draft, org.tenant, JSON.stringify(body), managerId],
  );
  await pool.query(
    `INSERT INTO cntn.review (id, tenant_id, draft_id, version_number, status, submitted_by,
                              publish_at)
     VALUES ($1, $2, $3, 1, 'scheduled', $4, $5)`,
    [ids.review, org.tenant, ids.draft, managerId, reviewAt],
  );
}

async function seedAccounts() {
  const verified = { supported: true, verified_at: new Date().toISOString() };
  const accounts = [
    [ids.bale, 'bale', 'کانال خبری بله', { text: verified, channel_post: verified }],
    [ids.rubika, 'rubika', 'کانال روبیکا', { text: verified }],
  ] as const;
  for (const [id, provider, name, capabilities] of accounts)
    await pool.query(
      `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, capabilities,
                                 status, business_unit_id)
       VALUES ($1, $2, $3, $4, $5, $6, 'active', $7)`,
      [id, org.tenant, provider, randomUUID(), name, capabilities, org.unit],
    );
}

/** The manual card the worker opened and the Rubika target waiting for evidence. */
async function seedManualHandoff(managerId: string) {
  await pool.query(
    `INSERT INTO task.board (id, tenant_id, key, name, swimlane_by)
     VALUES ($1, $2, 'content', 'محتوا', 'none')`,
    [ids.board, org.tenant],
  );
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO task.board_column (board_id, key, name, position) VALUES ($1, 'open', 'باز', 0)
     RETURNING id`,
    [ids.board],
  );
  await pool.query(
    `INSERT INTO task.task (id, tenant_id, board_id, column_id, kind, title, team_id)
     VALUES ($1, $2, $3, $4, 'standalone', 'انتشار دستی: پست نوروز', $5)`,
    [ids.card, org.tenant, ids.board, rows[0]?.id, org.teamA],
  );
  await pool.query(
    `INSERT INTO cntn.publication (id, tenant_id, business_unit_id, review_id, draft_id,
       version_number, account_id, chat_id, status, bundle, task_id, error, requested_by)
     VALUES ($1, $2, $3, $4, $5, 1, $6, '@lavin_rubika', 'awaiting_manual', $7, $8,
             'UNSUPPORTED_CAPABILITY: channel_post', $9)`,
    [
      ids.manual,
      org.tenant,
      org.unit,
      ids.review,
      ids.draft,
      ids.rubika,
      { text: BUNDLE, render_id: null, files: [] },
      ids.card,
      managerId,
    ],
  );
}

/** What the worker's `content-metrics` loop stored for the Rubika target (T-327). */
async function seedMetrics() {
  const metrics = [
    ['impressions', null, null, 'channel_statistics_unavailable'],
    ['clicks', 42, 'short_link', null],
    ['leads', 3, 'crm', null],
    ['conversions', null, null, 'no_campaign'],
  ] as const;
  for (const [metric, value, source, reason] of metrics)
    await pool.query(
      `INSERT INTO mktg.content_metric (tenant_id, business_unit_id, publication_id, draft_id,
         account_id, chat_id, published_at, metric, value, source, reason, fetched_at)
       VALUES ($1, $2, $3, $4, $5, '@lavin_rubika', now() - interval '1 day', $6, $7, $8, $9, now())`,
      [org.tenant, org.unit, ids.manual, ids.draft, ids.rubika, metric, value, source, reason],
    );
}

async function seed() {
  org = await seedOrganization(pool, realm.secrets.tenantId);
  const person = async (user: RealmUser, role: string) =>
    addPerson(pool, org, {
      subject: await createRealmUser(realm, user),
      username: user.username,
      role,
      team: org.teamA,
    });
  const managerId = await person(manager, 'marketing_manager');
  await person(approver, 'brand_approver');
  await seedDraft(managerId);
  await seedAccounts();
  await seedManualHandoff(managerId);
  await seedMetrics();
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
  const kek = kekFromBytes(randomBytes(32));
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    contentRoutes({ pool, audit }),
    channelRoutes({ pool, audit, kek, publicUrl: 'https://channels.lavin.test' }),
    marketingRoutes({ pool, audit, webUrl: base }),
  ]);
  await seed();
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'publications' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

async function open(page: Page, user: RealmUser) {
  await signIn(page, `${base}/content/drafts/${ids.draft}`, realm, user);
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { name: 'انتشار' })).toBeVisible();
}

async function pickTime(scope: Locator, day: typeof reviewDay, time: string) {
  const field = scope.getByLabel('روز انتشار', { exact: true });
  await field.fill(dayText(day));
  await field.press('Tab');
  await scope.getByLabel('ساعت', { exact: true }).fill(time);
}

const target = (page: Page, chat: string) =>
  page.getByRole('list', { name: 'انتشار' }).getByRole('listitem').filter({ hasText: chat });

async function row(id: string) {
  const { rows } = await pool.query<{
    status: string;
    method: string | null;
    publish_at: Date | null;
    evidence_url: string | null;
  }>('SELECT status, method, publish_at, evidence_url FROM cntn.publication WHERE id = $1', [id]);
  return rows[0];
}

async function addBaleTarget(page: Page) {
  const form = page.getByRole('group', { name: 'مقصد تازه' });
  await form.getByLabel('حساب کانال').selectOption({ label: 'کانال خبری بله (بله)' });
  await form.getByLabel('شناسهٔ کانال یا گفت‌وگو').fill('@lavin_morning');
  await pickTime(form, reviewDay, '09:00');
  await form.getByRole('button', { name: 'افزودن مقصد' }).click();
  await expect(
    page.getByText('زمان انتشار باید در آینده و نه پیش از زمان بازبینی باشد.'),
  ).toBeVisible();
  await form.getByLabel('ساعت', { exact: true }).fill('18:00');
  await form.getByRole('button', { name: 'افزودن مقصد' }).click();
  await expect(page.getByText('مقصد انتشار افزوده شد.')).toBeVisible();
  const added = target(page, '@lavin_morning');
  await expect(added).toContainText('زمان‌بندی‌شده');
  await expect(added).toContainText('زمان اختصاصی این مقصد');
}

async function retimeBaleTarget(page: Page) {
  const added = target(page, '@lavin_morning');
  const { rows } = await pool.query<{ id: string; publish_at: Date }>(
    "SELECT id, publish_at FROM cntn.publication WHERE chat_id = '@lavin_morning'",
  );
  expect(rows[0]?.publish_at.toISOString()).toBe(at(reviewDay, 18));
  await pickTime(added, nextDay, '08:00');
  await added.getByRole('button', { name: 'ذخیرهٔ زمان' }).click();
  await expect(page.getByText('زمان انتشار به‌روز شد.')).toBeVisible();
  await expect
    .poll(async () => (await row(rows[0]?.id ?? ''))?.publish_at?.toISOString())
    .toBe(at(nextDay, 8));
  await added.getByRole('button', { name: 'انتشار در زمان بازبینی' }).click();
  await expect.poll(async () => (await row(rows[0]?.id ?? ''))?.publish_at ?? null).toBeNull();
  await expect(added).not.toContainText('زمان اختصاصی این مقصد');
  await expect(added.getByRole('button', { name: 'انتشار در زمان بازبینی' })).toHaveCount(0);
}

async function recordManualEvidence(page: Page) {
  const manual = target(page, '@lavin_rubika');
  await expect(manual).toContainText('در انتظار انتشار دستی');
  await expect(manual).toContainText(BUNDLE);
  await expect(manual.getByRole('link', { name: 'کارت انتشار دستی' })).toHaveAttribute(
    'href',
    `/tasks/${ids.card}`,
  );
  const link = manual.getByLabel('پیوند پست منتشرشده (https)');
  await link.fill('http://rubika.ir/lavin_rubika/1');
  await manual.getByRole('button', { name: 'ثبت مدرک انتشار' }).click();
  await expect(page.getByText('پیوند مدرک باید با https:// آغاز شود.')).toBeVisible();
  await link.fill('https://rubika.ir/lavin_rubika/1');
  await manual.getByRole('button', { name: 'ثبت مدرک انتشار' }).click();
  await expect(page.getByText('مدرک انتشار ثبت شد.')).toBeVisible();
  await expect(manual).toContainText('منتشر شد');
  await expect(manual).toContainText('دستی');
  expect(await row(ids.manual)).toMatchObject({
    status: 'published',
    method: 'manual',
    evidence_url: 'https://rubika.ir/lavin_rubika/1',
  });
}

async function readMetrics(page: Page) {
  const section = page.getByRole('region', { name: 'کارایی محتوا' });
  const target = section.getByRole('row').filter({ hasText: '@lavin_rubika' });
  await expect(target).toContainText('کانال روبیکا');
  await expect(target.getByRole('cell', { name: /^۴۲\s*از لینک کوتاه، /u })).toBeVisible();
  await expect(target.getByRole('cell', { name: /^۳\s*از سرنخ‌های ثبت‌شده، /u })).toBeVisible();
  await expect(target).toContainText('نامعلوماین کانال آماری به لاوین نمی‌دهد.');
  await expect(target).toContainText('نامعلوماین محتوا به کمپینی وصل نیست.');
}

test('a marketing manager adds, retimes and hands over publication targets', async ({ page }) => {
  test.setTimeout(300_000);
  await open(page, manager);
  await addBaleTarget(page);
  await retimeBaleTarget(page);
  await recordManualEvidence(page);
  await readMetrics(page);
  await expectNoAxeViolations(page);
});

test('a brand approver sees the targets without forms', async ({ page }) => {
  test.setTimeout(300_000);
  await open(page, approver);
  await expect(target(page, '@lavin_morning')).toContainText('زمان‌بندی‌شده');
  await expect(target(page, '@lavin_rubika')).toContainText('منتشر شد');
  await expect(page.getByRole('group', { name: 'مقصد تازه' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'ذخیرهٔ زمان' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'ثبت مدرک انتشار' })).toHaveCount(0);
  // No `marketing.analytics.view`: no metrics section (and no denied API call behind it).
  await expect(page.getByRole('heading', { name: 'کارایی محتوا' })).toHaveCount(0);
  await expectNoAxeViolations(page);
});
