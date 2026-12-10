// T-210 in a real browser: signed in through the `lavin` realm as a support supervisor of team A,
// the agent sees only team A's conversations (team B's is neither listed nor openable), assigns
// one to themself, replies with a canned reply, and sees a new inbound message and a new
// conversation arrive live over SSE. axe on the inbox page. T-352: the canned reply title is
// written in two languages; the same user, once their language is English, sees the English one.
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startInboxStack, type InboxStack } from './support/inbox-stack.ts';
import { breakGlassSubject, signIn, startValkey, startWeb, stopWeb } from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let backend: InboxStack;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
const org = { teamA: randomUUID(), teamB: randomUUID(), account: randomUUID(), userId: '' };
const CANNED = [
  {
    key: 'greeting',
    title: { fa: 'خوشامد', en: 'Welcome' },
    text: 'سلام، چطور می‌توانیم کمکتان کنیم؟',
  },
];
const cannedOption = (page: Page) => page.locator('option[value="greeting"]');

test.describe.configure({ mode: 'serial' });

/** Tenant, two support teams, the break-glass user as supervisor of team A, webchat, replies. */
async function seedTenant(tenant: string) {
  const { pool } = backend;
  const unit = randomUUID();
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  await pool.query(
    `INSERT INTO orgs.team (tenant_id, id, business_unit_id, name)
     VALUES ($1, $2, $4, 'پشتیبانی الف'), ($1, $3, $4, 'پشتیبانی ب')`,
    [tenant, org.teamA, org.teamB, unit],
  );
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local') RETURNING id`,
    [tenant, await breakGlassSubject(realm)],
  );
  org.userId = rows[0]?.id ?? '';
  await pool.query('INSERT INTO orgs.team_member (team_id, user_id) VALUES ($1, $2)', [
    org.teamA,
    org.userId,
  ]);
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'support_supervisor'`,
    [tenant, org.userId],
  );
  await seedChannel(tenant);
}

/** The webchat account and the tenant's canned replies. */
async function seedChannel(tenant: string) {
  const { pool } = backend;
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, status)
     VALUES ($1, $2, 'webchat', $3, 'وب‌چت', 'active')`,
    [org.account, tenant, randomUUID()],
  );
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('inbox.canned_replies', $1, 'prod', $2, 1, 'active', $3)`,
    [tenant, JSON.stringify(CANNED), org.userId],
  );
}

test.beforeAll(async () => {
  test.setTimeout(1_200_000);
  const port = await freePort();
  base = `http://localhost:${port}`;
  const [stack, cache] = await Promise.all([
    startRealmStack({ LAVIN_WEB_URL: base }),
    startValkey(),
  ]);
  realm = stack;
  valkey = cache;
  backend = await startInboxStack(realm.keycloakUrl);
  await seedTenant(realm.secrets.tenantId);
  web = await startWeb({ port, base, realm, cache, apiUrl: backend.apiUrl, name: 'inbox' });
});

test.afterAll(async () => {
  stopWeb(web);
  await Promise.all([backend?.stop(), realm?.stop(), valkey?.container.stop()]);
});

const receive = (team: string, text: string, chatId?: string) =>
  backend.receive({
    tenant: realm.secrets.tenantId,
    account: org.account,
    team,
    text,
    ...(chatId ? { chatId } : {}),
  });

const items = (page: Page) => page.getByTestId('conversation-item');
const item = (page: Page, id: string) => page.locator(`[data-conversation-id="${id}"]`);
const thread = (page: Page) => page.getByTestId('thread-message');

async function expectNoSeriousViolations(page: Page) {
  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter((entry) =>
    ['serious', 'critical'].includes(entry.impact ?? ''),
  );
  expect(serious.map((entry) => entry.id)).toEqual([]);
}

test('inbox: scoped list, assign, canned reply, live inbound', async ({ page }) => {
  const mine = await receive(org.teamA, 'سلام، سفارشم هنوز نرسیده است.');
  const other = await receive(org.teamB, 'پیام مشتری تیم ب');

  await signIn(page, `${base}/inbox`, realm);
  await expect(page.getByRole('heading', { name: 'صندوق پیام‌ها' })).toBeVisible();
  await expect(items(page)).toHaveCount(1);
  await expect(item(page, other.conversationId)).toHaveCount(0);
  await page.goto(`${base}/inbox?c=${other.conversationId}`);
  await expect(page.getByText('یک گفتگو را از فهرست انتخاب کنید.')).toBeVisible();

  await item(page, mine.conversationId).click();
  await expect(page).toHaveURL(`${base}/inbox?c=${mine.conversationId}`);
  await expect(thread(page)).toHaveText([/سفارشم هنوز نرسیده/u]);
  await page.getByRole('button', { name: 'ارجاع به من' }).click();
  await expect(page.getByTestId('inbox-message')).toHaveText('مسئول گفتگو به‌روز شد.');
  await expect(page.getByTestId('conversation-owner')).toContainText('مسئول: من');

  await expect(cannedOption(page)).toHaveText('خوشامد');
  await page.getByLabel('پاسخ آماده').selectOption('greeting');
  await expect(page.getByLabel('متن پاسخ یا یادداشت')).toHaveValue(CANNED[0]?.text ?? '');
  await page.getByRole('button', { name: 'ارسال پاسخ' }).click();
  await expect(page.getByTestId('inbox-message')).toHaveText('پاسخ برای ارسال ثبت شد.');
  await expect(thread(page).filter({ hasText: 'چطور می‌توانیم' })).toHaveAttribute(
    'data-direction',
    'out',
  );
  const sent = await backend.pool.query(
    "SELECT 1 FROM evnt.outbox WHERE event_type = 'message.send.requested.v1' AND payload->>'account_id' = $1",
    [org.account],
  );
  expect(sent.rowCount).toBe(1);

  await receive(org.teamA, 'ممنون، کد پیگیری را می‌فرستم.', mine.chatId);
  await expect(thread(page).filter({ hasText: 'کد پیگیری' })).toBeVisible({ timeout: 20_000 });
  const fresh = await receive(org.teamA, 'سلام، سؤال دیگری دارم.');
  await expect(item(page, fresh.conversationId)).toBeVisible({ timeout: 20_000 });
  await expect(items(page)).toHaveCount(2);

  await expectNoSeriousViolations(page);
});

test('T-352: an English user sees the English canned reply title', async ({ page }) => {
  await backend.pool.query("UPDATE orgs.user_profile SET ui_locale = 'en' WHERE id = $1", [
    org.userId,
  ]);
  const conversation = await receive(org.teamA, 'Hello, one more question.');
  await signIn(page, `${base}/inbox?c=${conversation.conversationId}`, realm);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(cannedOption(page)).toHaveText('Welcome');
});
