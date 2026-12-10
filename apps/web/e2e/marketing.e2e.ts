// T-326 in a real browser against real Keycloak, Flowable (BPM-CAMPAIGN-01) and the marketing,
// content and tasks APIs: a marketer creates a workspace, a campaign in it, a touchpoint with UTM
// and a short link, a lead form, previews a segment and sends the campaign for approval; a second
// marketing manager of the unit reviews and approves it on the campaign page (card moves through
// the transition API) and the campaign ends `scheduled` with them as approver. A support agent
// without `marketing.campaign.view` gets the forbidden page. axe finds nothing on each page.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startCampaignStack } from './support/campaign-stack.ts';
import {
  breakGlassSubject,
  createRealmUser,
  signIn,
  startValkey,
  startWeb,
  stopWeb,
  type RealmUser,
} from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let stack: Awaited<ReturnType<typeof startCampaignStack>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let tenant: string;
let campaignUrl = '';
const unit = randomUUID();
const password = randomBytes(12).toString('hex');
const approver: RealmUser = { username: 'approver2', password };
const agent: RealmUser = { username: 'agent1', password };
const people = { owner: '', approver: '' };

test.describe.configure({ mode: 'serial' });

const COLUMNS: [string, string | null, boolean][] = [
  ['در انتظار', null, false],
  ['بازبینی شد', 'reviewed', false],
  ['تأیید شد', 'approved', false],
  ['نیاز به اصلاح', 'changes_requested', false],
  ['ارسال دوباره', 'resubmitted', false],
  ['شروع شد', 'started', false],
  ['رد شد', 'rejected', true],
  ['پس گرفته شد', 'withdrawn', true],
  ['انجام شد', 'completed', true],
  ['لغو شد', 'cancelled', true],
];

async function seedOrg() {
  const { pool } = stack;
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
  const board = await pool.query<{ id: string }>(
    "INSERT INTO task.board (tenant_id, key, name) VALUES ($1, 'marketing', 'برد بازاریابی') RETURNING id",
    [tenant],
  );
  for (const [position, [name, outcome, terminal]] of COLUMNS.entries())
    await pool.query(
      `INSERT INTO task.board_column (board_id, key, name, position, bpm_outcome, is_terminal)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [board.rows[0]?.id, outcome ?? 'awaiting', name, position, outcome, terminal],
    );
}

/** A local profile bound to `role` (tenant-wide, or in the unit). */
async function person(subject: string, username: string, role: string) {
  const { pool } = stack;
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source, business_unit_id)
     VALUES ($1, $2, $3, $3, 'local', $4) RETURNING id`,
    [tenant, subject, username, unit],
  );
  const scope = role === 'super_admin' ? ['tenant', null] : ['business_unit', unit];
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, $4::auth.scope_type, $5 FROM auth.role
      WHERE tenant_id IS NULL AND key = $3`,
    [tenant, rows[0]?.id, role, ...scope],
  );
  return String(rows[0]?.id);
}

async function seedSegment() {
  const { rows } = await stack.pool.query<{ id: string }>(
    `INSERT INTO mktg.segment (tenant_id, business_unit_id, owner_id, name)
     VALUES ($1, $2, $3, 'مشتریان بله') RETURNING id`,
    [tenant, unit, people.owner],
  );
  const definition = {
    match: 'all',
    rules: [{ kind: 'field', field: 'email', op: 'contains', value: '@nobody.example' }],
  };
  await stack.pool.query(
    `INSERT INTO mktg.segment_version (tenant_id, segment_id, number, channel, definition, created_by)
     VALUES ($1, $2, 1, 'bale', $3, $4)`,
    [tenant, rows[0]?.id, JSON.stringify(definition), people.owner],
  );
}

test.beforeAll(async () => {
  test.setTimeout(900_000);
  const port = await freePort();
  base = `http://localhost:${port}`;
  [realm, valkey] = await Promise.all([startRealmStack({ LAVIN_WEB_URL: base }), startValkey()]);
  stack = await startCampaignStack(realm.keycloakUrl, base);
  tenant = realm.secrets.tenantId;
  await seedOrg();
  people.owner = await person(await breakGlassSubject(realm), 'breakglass', 'super_admin');
  people.approver = await person(
    await createRealmUser(realm, approver),
    approver.username,
    'marketing_manager',
  );
  await person(await createRealmUser(realm, agent), agent.username, 'support_agent');
  await seedSegment();
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: stack.apiUrl, name: 'mktg' });
});

test.afterAll(async () => {
  stopWeb(web);
  await stack?.stop();
  await Promise.all([realm?.stop(), valkey?.container.stop()]);
});

const hydrated = (page: Page) => page.waitForLoadState('networkidle');

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

/** Types a Jalali date into a date picker and leaves the field, which commits it. */
async function pickDate(form: Locator, label: string, date: string) {
  const field = form.getByLabel(label, { exact: true });
  await field.fill(date);
  await field.press('Tab');
}

async function createWorkspace(page: Page) {
  const form = page.getByRole('form', { name: 'فضای کاری تازه' });
  await form.getByLabel('نام فضای کاری').fill('نوروز ۱۴۰۶');
  await pickDate(form, 'تاریخ شروع', '1406/01/01');
  await pickDate(form, 'تاریخ پایان', '1406/03/31');
  await form.getByLabel('بودجه (ریال)').fill('5000000000');
  await form.getByRole('button', { name: 'ساخت فضای کاری' }).click();
  await expect(page).toHaveURL(/\/marketing\/workspaces\/[0-9a-f-]{36}$/u, { timeout: 30_000 });
}

async function createCampaign(page: Page) {
  const form = page.getByRole('form', { name: 'کمپین تازه' });
  await form.getByLabel('نام کمپین').fill('کمپین بهار');
  await pickDate(form, 'تاریخ شروع', '1406/01/10');
  await pickDate(form, 'تاریخ پایان', '1406/02/10');
  await form.getByRole('button', { name: 'ساخت کمپین' }).click();
  await expect(page).toHaveURL(/\/marketing\/campaigns\/[0-9a-f-]{36}$/u, { timeout: 30_000 });
}

async function addTouchpoint(page: Page) {
  const form = page.getByRole('form', { name: 'نقطهٔ تماس تازه' });
  await form.getByLabel('مقصد انتشار (شناسهٔ کانال)').fill('@lavin_news');
  await form.getByLabel('سگمنت مخاطبان').selectOption({ label: 'مشتریان بله' });
  await form.getByRole('button', { name: 'پیش‌نمایش مخاطبان' }).click();
  await expect(form.getByTestId('segment-preview')).toContainText('۰ مخاطب');
  await pickDate(form, 'روز اجرا', '1406/01/15');
  await form.getByLabel('ساعت اجرا (تهران)').fill('10:30');
  await form.getByLabel('utm_source').fill('Bale');
  await form.getByLabel('utm_campaign').fill('Nowruz Sale');
  await form.getByRole('button', { name: 'افزودن نقطهٔ تماس' }).click();
  const touchpoint = page.getByTestId('touchpoint');
  await expect(touchpoint).toContainText('utm_source=bale · utm_campaign=nowruz_sale');
  await expect(touchpoint).toContainText('۱۰:۳۰');
  await expect(touchpoint).toContainText('مشتریان بله');
}

async function addShortLink(page: Page) {
  const form = page.getByRole('form', { name: 'لینک کوتاه تازه' });
  await form.getByLabel('نشانی مقصد').fill('https://shop.example/offer');
  await form.getByRole('button', { name: 'ساخت لینک کوتاه' }).click();
  const link = page.getByTestId('short-link');
  await expect(link).toContainText(`${base}/l/`);
  await expect(link).toContainText('utm_campaign=nowruz_sale');
}

async function addLeadForm(page: Page) {
  const form = page.getByRole('form', { name: 'فرم تازه' });
  await form.getByLabel('عنوان فرم').fill('ثبت‌نام جشنواره');
  await form.getByLabel('متن رضایت').fill('با دریافت پیام‌های تبلیغاتی موافقم.');
  await form.getByRole('button', { name: 'ساخت فرم' }).click();
  await expect(page.getByTestId('lead-form')).toContainText('ثبت‌نام جشنواره');
}

const status = (page: Page) => page.getByTestId('campaign-status').first();

test('a user without campaign view gets the forbidden page; axe 0', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/marketing`, realm, agent);
  await expect(page.getByTestId('forbidden')).toBeVisible();
  await expectNoAxeViolations(page);
});

test('workspace → campaign → touchpoint with short link → sent for approval; axe 0', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/marketing`, realm);
  await hydrated(page);
  await expectNoAxeViolations(page);
  await createWorkspace(page);
  await hydrated(page);
  await expectNoAxeViolations(page);
  await createCampaign(page);
  await hydrated(page);
  campaignUrl = page.url();
  await expect(status(page)).toHaveAttribute('data-status', 'draft');
  await addTouchpoint(page);
  await addShortLink(page);
  await addLeadForm(page);
  await expectNoAxeViolations(page);
  await page.getByRole('button', { name: 'ارسال برای تأیید' }).click();
  await expect(status(page)).toHaveAttribute('data-status', 'in_review');
  await stack.pump(tenant);
});

test('a second marketing manager reviews and approves on the campaign page; axe 0', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, campaignUrl, realm, approver);
  await hydrated(page);
  const card = page.getByTestId('decision-card');
  await expect(card).toContainText('بازبینی کمپین');
  await expectNoAxeViolations(page);
  await card.getByRole('button', { name: 'بازبینی شد' }).click();
  await expect(status(page)).toHaveAttribute('data-status', 'in_approval');
  await stack.pump(tenant);
  await page.reload();
  await hydrated(page);
  await expect(card).toContainText('تأیید برند و حقوقی کمپین');
  await card.getByRole('button', { name: 'تأیید شد' }).click();
  await expect(status(page)).toHaveAttribute('data-status', 'scheduled');
  await expect(page.getByTestId('campaign-step')).toHaveCount(3);
  const { rows } = await stack.pool.query<{ status: string; approved_by: string }>(
    'SELECT status, approved_by FROM mktg.campaign WHERE tenant_id = $1',
    [tenant],
  );
  expect(rows).toEqual([{ status: 'scheduled', approved_by: people.approver }]);
});
