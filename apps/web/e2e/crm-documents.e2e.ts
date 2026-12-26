// T-542 in a real browser against real Keycloak, Corteza and Flowable (quote process + discount
// rule), with the document worker run in-process: a sales agent makes a quote with a 12 % discount
// on their deal; it waits for the manager's approval. The manager approves, the PDF opens and the
// customer link is issued; the customer opens it (viewed). A revised quote needs a new approval
// and the old link stops working; after the new approval the customer accepts. axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { salesRoutes } from '@lavin/api';
import { loadAccess } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import { kekFromBytes } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Browser, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startDatabase } from './support/api-stack.ts';
import {
  addPerson,
  seedOrganization,
  startCrmApi,
  type Organization,
} from './support/crm-stack.ts';
import { startQuoteApproval } from './support/quote-stack.ts';
import {
  createRealmUser,
  goto,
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
let approval: Awaited<ReturnType<typeof startQuoteApproval>> | undefined;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let org: Organization;
const manager: RealmUser = { username: 'manager1', password: randomBytes(12).toString('hex') };
const agent: RealmUser = { username: 'agent1', password: randomBytes(12).toString('hex') };
const made = { deal: '', document: '', link: '' };

test.describe.configure({ mode: 'serial' });

/** The agent's deal, made in the CRM directly (deal pages are T-541's test). */
async function createDeal(subject: string, agentId: string) {
  const access = await loadAccess(pool, {
    kind: 'user',
    groups: [],
    subject,
    tenantId: org.tenant,
  });
  const deal = await backend.repository.crm.create(
    access,
    'deal',
    { title: 'سرور سازمانی' },
    { teamId: org.teamA, businessUnitId: org.unit, ownerUserId: agentId },
  );
  if (!deal) throw new Error('deal not created');
  return recordAggregateId(org.tenant, 'deal', deal.id);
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
  backend = await startCrmApi(pool, realm.keycloakUrl, (deps) => [salesRoutes({ ...deps, kek })]);
  org = await seedOrganization(pool, realm.secrets.tenantId);
  await addPerson(pool, org, {
    subject: await createRealmUser(realm, manager),
    username: manager.username,
    role: 'sales_manager',
    team: org.teamA,
  });
  const agentSubject = await createRealmUser(realm, agent);
  const agentId = await addPerson(pool, org, {
    subject: agentSubject,
    username: agent.username,
    role: 'sales_agent',
    team: org.teamA,
  });
  made.deal = await createDeal(agentSubject, agentId);
  approval = await startQuoteApproval(pool, org.tenant);
  const name = 'crm-documents';
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: backend.api.url, name });
});

test.afterAll(async () => {
  stopWeb(web);
  await approval?.stop();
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
const documentPage = () => `${base}/crm/deals/${made.deal}/documents/${made.document}`;
const state = (page: Page) => page.locator('main [data-testid="document-state"]').first();

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

/** Follows a PDF link with the page's cookies and checks that a PDF comes back. */
async function expectPdf(page: Page, name: string) {
  const href = await page.getByRole('link', { name }).getAttribute('href');
  const response = await page.request.get(new URL(href ?? '', base).toString());
  expect(response.headers()['content-type']).toBe('application/pdf');
  expect((await response.body()).subarray(0, 5).toString()).toBe('%PDF-');
}

async function issueLink(page: Page) {
  await page.getByRole('button', { name: 'ساخت پیوند برای مشتری' }).click();
  const box = page.getByRole('textbox', { name: 'پیوند مشتری' });
  await expect(box).toHaveValue(/\/d\/[0-9a-f-]{36}\.[\w-]{43}$/u);
  await expect(state(page)).toHaveText('پیوند برای مشتری ساخته شد');
  return box.inputValue();
}

async function visit(browser: Browser, link: string) {
  const context = await browser.newContext();
  const visitor = await context.newPage();
  await goto(visitor, link);
  await hydrated(visitor);
  return { visitor, close: () => context.close() };
}

test('an agent makes a quote on their deal; it waits for the manager', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/deals/${made.deal}`, realm, agent);
  await hydrated(page);
  const section = page.getByRole('region', { name: 'پیش‌فاکتورها و قراردادها' });
  await expect(section).toContainText('هنوز سندی برای این فرصت فروش ساخته نشده است.');
  await expectNoAxeViolations(page);
  await section.getByRole('link', { name: 'سند جدید' }).click();
  await page.waitForURL(`${base}/crm/deals/${made.deal}/documents/new`);
  await hydrated(page);
  await expectNoAxeViolations(page);
  await page.getByLabel('عنوان', { exact: true }).fill('پیش‌فاکتور سرور');
  await page
    .getByLabel('متن (بندها را با یک خط خالی از هم جدا کنید)')
    .fill('سه سرور\n\nنصب رایگان');
  await page.getByLabel('درصد تخفیف', { exact: true }).fill('۱۲');
  await page.getByRole('button', { name: 'ساخت سند' }).click();
  await page.waitForURL(/\/documents\/[0-9a-f-]{36}$/u);
  made.document = new URL(page.url()).pathname.split('/').at(-1) ?? '';
  await expect(state(page)).toHaveText('در انتظار تأیید مدیر', { timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'تأیید', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'ساخت پیوند برای مشتری' })).toHaveCount(0);
  await expectNoAxeViolations(page);
});

test('the manager approves; the PDF opens and the customer link is issued', async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  await signIn(page, documentPage(), realm, manager);
  await hydrated(page);
  await page.getByRole('button', { name: 'تأیید', exact: true }).click();
  await expect(state(page)).toHaveText('تأیید شد؛ آمادهٔ ارسال', { timeout: 60_000 });
  await expectPdf(page, 'PDF نسخهٔ ۱');
  made.link = await issueLink(page);
  await expectNoAxeViolations(page);
  const { visitor, close } = await visit(browser, made.link);
  await expect(visitor.getByRole('heading', { name: 'سند فروش' })).toBeVisible();
  await expectPdf(visitor, 'مشاهدهٔ فایل PDF');
  await expectNoAxeViolations(visitor);
  await close();
  await page.reload();
  await expect(state(page)).toHaveText('مشتری آن را دید');
});

test('a revised quote needs a new approval and the old link stops working', async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  await signIn(page, documentPage(), realm, agent);
  await hydrated(page);
  const form = page.getByRole('form', { name: 'نسخهٔ جدید' });
  await form.getByLabel('درصد تخفیف', { exact: true }).fill('۱۵');
  await form.getByRole('button', { name: 'ثبت نسخهٔ جدید' }).click();
  await expect(page.getByRole('region', { name: 'وضعیت تأیید' })).toContainText('نسخهٔ ۲');
  await expect(state(page)).toHaveText('در انتظار تأیید مدیر', { timeout: 60_000 });
  const history = page.getByRole('region', { name: 'تاریخچهٔ نسخه‌ها' });
  await expect(history).toContainText('جایگزین‌شده با نسخهٔ جدید');
  await expectNoAxeViolations(page);
  const { visitor, close } = await visit(browser, made.link);
  await expect(visitor.getByRole('status')).toHaveText(
    'این پیوند دیگر معتبر نیست؛ از فروشنده پیوند تازه بخواهید.',
  );
  await close();
});

test('after the new approval the customer accepts', async ({ page, browser }) => {
  test.setTimeout(300_000);
  await signIn(page, documentPage(), realm, manager);
  await hydrated(page);
  await page.getByRole('button', { name: 'تأیید', exact: true }).click();
  await expect(state(page)).toHaveText('تأیید شد؛ آمادهٔ ارسال', { timeout: 60_000 });
  const link = await issueLink(page);
  const { visitor, close } = await visit(browser, link);
  await visitor.getByRole('button', { name: 'می‌پذیرم' }).click();
  await expect(visitor.getByRole('status')).toHaveText('پذیرش شما ثبت شد. سپاس‌گزاریم.');
  await expectNoAxeViolations(visitor);
  await close();
  await page.goto(`${base}/crm/deals/${made.deal}`);
  await hydrated(page);
  const section = page.getByRole('region', { name: 'پیش‌فاکتورها و قراردادها' });
  await expect(section.getByTestId('document-state')).toHaveText('مشتری پذیرفت');
  await expectNoAxeViolations(page);
});
