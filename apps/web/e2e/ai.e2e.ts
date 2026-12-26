// T-310 in a real browser against real Keycloak, the real AI gateway on real Ollama and SeaweedFS:
// a prompt draft is activated only by a second user; a knowledge file is uploaded, indexed by the
// ingestion loop and cited in a streamed answer; the inbox assist panel summarizes a conversation
// and a proposed create_task runs only after confirm; axe finds nothing on the AI pages; a user
// without the permission gets the forbidden page while the API answered 403.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startAiStack, type AiStack } from './support/ai-stack.ts';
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
let backend: AiStack;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
const org = { unit: randomUUID(), team: randomUUID(), board: '', account: randomUUID() };
const people = { admin: '', approver: '' };
const approver = { username: 'approver', password: `${randomBytes(12).toString('hex')}Aa1!` };
const HOURS = 'ساعت کاری پشتیبانی شنبه تا چهارشنبه از ساعت ۸ صبح تا ۱۷ است و پنجشنبه‌ها تعطیل است.';
const PROMPTS = [
  ['ai.summarize', 'این گفتگو را در دو جمله به فارسی خلاصه کن.'],
  ['ai.next_action', 'یک اقدام بعدی مشخص برای کارشناس پیشنهاد بده.'],
  [
    'ai.agent',
    'تو دستیار کارشناس پشتیبانی هستی. اگر کاربر خواست چیزی ثبت شود، ابزار مناسب را با عنوان کوتاه ' +
      'فارسی صدا بزن؛ وگرنه کوتاه و به فارسی پاسخ بده.',
  ],
] as const;

test.describe.configure({ mode: 'serial' });

async function addPerson(
  tenant: string,
  input: { subject: string; username: string; role: string },
) {
  const { rows } = await backend.pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, $3, $3, 'local') RETURNING id`,
    [tenant, input.subject, input.username],
  );
  const id = rows[0]?.id ?? '';
  await backend.pool.query('INSERT INTO orgs.team_member (team_id, user_id) VALUES ($1, $2)', [
    org.team,
    id,
  ]);
  await backend.pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = $3`,
    [tenant, id, input.role],
  );
  return id;
}

/** Tenant, unit, team; break-glass as super_admin and a second realm user as ai_admin. */
async function seedPeople(tenant: string) {
  const { pool } = backend;
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    org.unit,
  ]);
  await pool.query(
    "INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $3, 'پشتیبانی')",
    [tenant, org.team, org.unit],
  );
  const admin = { subject: await breakGlassSubject(realm), username: 'breakglass' };
  people.admin = await addPerson(tenant, { ...admin, role: 'super_admin' });
  const subject = await createRealmUser(realm, approver);
  people.approver = await addPerson(tenant, { subject, username: 'approver', role: 'ai_admin' });
}

/** A task board of the team, a webchat account and the active prompts the assist panel uses. */
async function seedWork(tenant: string) {
  const { pool } = backend;
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO task.board (tenant_id, key, name, owner_team) VALUES ($1, 'follow', 'پیگیری‌ها', $2) RETURNING id",
    [tenant, org.team],
  );
  org.board = rows[0]?.id ?? '';
  await pool.query(
    "INSERT INTO task.board_column (board_id, key, name, position) VALUES ($1, 'todo', 'انجام', 0)",
    [org.board],
  );
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, status)
     VALUES ($1, $2, 'webchat', $3, 'وب‌چت', 'active')`,
    [org.account, tenant, randomUUID()],
  );
  for (const [key, body] of PROMPTS)
    await pool.query(
      `INSERT INTO aiml.prompt_version
         (tenant_id, prompt_key, version, body, model_ref, params, status, created_by, approved_by)
       VALUES ($1, $2, 1, $3, 'chat', '{"max_tokens":160,"temperature":0}', 'active', $4, $5)`,
      [tenant, key, body, people.admin, people.approver],
    );
}

test.beforeAll(async () => {
  test.setTimeout(1_200_000);
  const port = await freePort();
  base = `http://localhost:${port}`;
  [realm, valkey] = await Promise.all([startRealmStack({ LAVIN_WEB_URL: base }), startValkey()]);
  const tenant = realm.secrets.tenantId;
  backend = await startAiStack(realm.keycloakUrl, tenant);
  await seedPeople(tenant);
  await seedWork(tenant);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: backend.apiUrl, name: 'ai' });
});

test.afterAll(async () => {
  stopWeb(web);
  await Promise.all([backend?.stop(), realm?.stop(), valkey?.container.stop()]);
});

/** Clears first: text typed before hydration stays in the DOM, and React then ignores the same
 * text typed again (its value tracker sees no change). */
async function enter(field: Locator, text: string) {
  await field.fill('');
  await field.fill(text);
}

/** The page can hydrate late and drops input given before; retry until `button` is enabled. */
async function fillForm(fill: () => Promise<void>, button: Locator) {
  await expect(async () => {
    await fill();
    await expect(button).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 120_000 });
}

/** Waits until the page's client code has loaded (a click before hydration is lost). */
const hydrated = (page: Page) => page.waitForLoadState('networkidle');

/** The browser's errors for the POST requests of `page` that were lost on the way, as they come. */
function lostRequests(page: Page) {
  const lost: string[] = [];
  page.on('requestfailed', (request) => {
    if (request.method() === 'POST') lost.push(request.failure()?.errorText ?? 'failed');
  });
  return lost;
}

const editor = (page: Page) => page.locator('section', { has: page.getByTestId('prompt-status') });
const newDraft = (page: Page) => page.getByRole('form', { name: 'پیش‌نویس تازه' });

test('prompt: a draft is submitted by its author and activated only by a second user', async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/ai/prompts`, realm);
  await hydrated(page);
  const create = newDraft(page).getByRole('button', { name: 'ساخت پیش‌نویس' });
  await fillForm(async () => {
    await enter(newDraft(page).getByLabel('کلید پرامپت'), 'ai.reply');
    await enter(
      newDraft(page).getByLabel('متن پرامپت'),
      'فقط از منابع داده‌شده، کوتاه و به فارسی پاسخ بده.',
    );
  }, create);
  await create.click();
  await expect(page).toHaveURL(/\/admin\/ai\/prompts\?id=/u);
  await expect(page.getByTestId('prompt-status')).toHaveText('وضعیت: پیش‌نویس');
  await editor(page).getByRole('button', { name: 'ارسال برای تأیید' }).click();
  await expect(page.getByTestId('prompt-status')).toHaveText('وضعیت: در انتظار تأیید');
  await editor(page).getByRole('button', { name: 'تأیید و فعال‌سازی' }).click();
  await expect(
    page.getByText('فعال‌سازی باید به دست کاربری جز نویسندهٔ پیش‌نویس انجام شود.'),
  ).toBeVisible();

  const context = await browser.newContext({ locale: 'fa-IR' });
  const second = await context.newPage();
  await signIn(second, page.url(), realm, approver);
  await hydrated(second);
  await editor(second).getByRole('button', { name: 'تأیید و فعال‌سازی' }).click();
  await expect(second.getByTestId('prompt-status')).toHaveText('وضعیت: فعال');
  await context.close();
  const { rows } = await backend.pool.query(
    "SELECT created_by, approved_by FROM aiml.prompt_version WHERE prompt_key = 'ai.reply' AND status = 'active'",
  );
  expect(rows).toEqual([{ created_by: people.admin, approved_by: people.approver }]);
});

test('knowledge: upload → indexed → ask → streamed answer with a clickable citation', async ({
  page,
}) => {
  test.setTimeout(600_000);
  await signIn(page, `${base}/knowledge`, realm);
  await hydrated(page);
  const upload = page.getByRole('button', { name: 'بارگذاری' });
  await fillForm(async () => {
    await page.getByLabel(/^فایل/u).setInputFiles({
      name: 'ساعت-کاری.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(`# ساعت کاری\n\n${HOURS}\n`, 'utf8'),
    });
    await enter(page.getByLabel('عنوان سند'), 'ساعت کاری پشتیبانی');
  }, upload);
  await upload.click();
  await expect(page.getByText('فایل بارگذاری شد و در صف نمایه‌سازی است.')).toBeVisible();
  await expect(page.getByTestId('knowledge-status')).toHaveText('نمایه‌شده', { timeout: 180_000 });

  await page.goto(`${base}/ai/chat`);
  const ask = page.getByRole('button', { name: 'بپرس' });
  await hydrated(page);
  await fillForm(() => enter(page.getByLabel('پرسش شما'), 'ساعت کاری پشتیبانی چیست؟'), ask);
  await ask.click();
  const answer = page.getByTestId('chat-answer');
  await expect(answer.getByTestId('citation')).toContainText('ساعت کاری پشتیبانی', {
    timeout: 300_000,
  });
  await expect(answer.locator('p[dir="auto"]')).toHaveText(/\S/u);
  await answer.getByTestId('citation').click();
  await expect(page).toHaveURL(/\/knowledge\/[0-9a-f-]{36}$/u);
  await expect(page.getByRole('heading', { name: 'ساعت کاری پشتیبانی' })).toBeVisible();
});

const tasksOnBoard = async () =>
  Number(
    (
      await backend.pool.query<{ n: string }>(
        'SELECT count(*) AS n FROM task.task WHERE board_id = $1',
        [org.board],
      )
    ).rows[0]?.n,
  );

test('inbox assist: summary, then a proposed create_task runs only after confirm', async ({
  page,
}) => {
  test.setTimeout(600_000);
  const tenant = realm.secrets.tenantId;
  const text = 'سلام، سفارش ۱۲۳ من هنوز نرسیده است. لطفاً فردا با من تماس بگیرید.';
  const { conversationId } = await backend.receive({
    tenant,
    account: org.account,
    team: org.team,
    text,
  });
  const lost = lostRequests(page);
  await signIn(page, `${base}/inbox?c=${conversationId}`, realm);
  await hydrated(page);
  const panel = page.getByRole('region', { name: 'دستیار هوشمند' });
  await panel.getByRole('button', { name: 'خلاصهٔ گفتگو' }).click();
  await expect(panel.getByTestId('ai-summary')).toHaveText(/\S/u, { timeout: 300_000 });

  await panel.getByLabel('برد کارها').selectOption({ label: 'پیگیری‌ها' });
  const request = panel.getByRole('button', { name: 'ارسال درخواست' });
  const message = 'یک کار برای پیگیری تلفنی فردای این مشتری ثبت کن.';
  await fillForm(
    () => enter(panel.getByLabel('از دستیار بخواهید کاری انجام دهد'), message),
    request,
  );
  await request.click();
  const answer = panel.getByTestId('ai-agent-answer');
  // A failure shows what the assistant answered instead, or the request lost on the way.
  await expect
    .poll(async () => [await answer.textContent(), ...lost], { timeout: 300_000 })
    .toEqual([expect.stringContaining('دستیار اقدامی پیشنهاد داد')]);
  const action = panel.getByTestId('ai-action');
  await expect(action).toHaveAttribute('data-status', 'pending');
  await expect(action).toContainText('ثبت کار');
  expect(await tasksOnBoard()).toBe(0);
  await action.getByRole('button', { name: 'تأیید' }).click();
  await expect(action.getByTestId('ai-action-status')).toHaveText('انجام شد');
  expect(await tasksOnBoard()).toBe(1);
});

test('axe: no violations on the AI pages', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/knowledge`, realm);
  const { rows } = await backend.pool.query<{ id: string }>(
    "SELECT id FROM aiml.prompt_version WHERE prompt_key = 'ai.reply' AND status = 'active'",
  );
  const { rows: conversations } = await backend.pool.query<{ id: string }>(
    'SELECT id FROM chnl.conversation LIMIT 1',
  );
  const paths = [
    '/knowledge',
    '/ai/chat',
    '/admin/ai/prompts',
    `/admin/ai/prompts?id=${rows[0]?.id}`,
    '/admin/ai/models',
    `/inbox?c=${conversations[0]?.id}`,
  ];
  for (const path of paths) {
    await page.goto(`${base}${path}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await hydrated(page);
    // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
    await expect(page).toHaveTitle(/\S/u);
    const results = await new AxeBuilder({ page }).analyze();
    expect({ path, violations: results.violations.map((entry) => entry.id) }).toEqual({
      path,
      violations: [],
    });
  }
});

test('a user without the permission sees the forbidden page; the API answered 403', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await backend.pool.query(
    `UPDATE auth.role_binding SET role_id = (SELECT id FROM auth.role WHERE tenant_id IS NULL AND key = 'viewer')
      WHERE principal_type = 'user' AND principal_id = $1`,
    [people.approver],
  );
  await signIn(page, `${base}/knowledge`, realm, approver);
  await expect(page.getByTestId('forbidden')).toHaveText('به این بخش دسترسی ندارید.');
  await page.goto(`${base}/admin/ai/prompts`);
  await expect(page.getByTestId('forbidden')).toBeVisible();
  const refused = backend.answers
    .filter((answer) => answer.status === 403)
    .map((answer) => answer.url);
  expect(refused).toEqual(
    expect.arrayContaining(['/api/v1/knowledge/documents', '/api/v1/ai/prompts']),
  );
});
