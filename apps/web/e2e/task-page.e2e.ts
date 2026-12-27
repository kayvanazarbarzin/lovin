// T-569 in a real browser against real Keycloak, the tasks API and SeaweedFS: a supervisor opens a
// card's page from the board, adds and ticks a checklist step (kept after a reload), adds a subtask
// and opens it, links a dependency (a cycle is refused in Persian) and removes it, mentions a
// teammate in a comment (one notification request for them) and uploads and downloads a file. When
// the connection breaks, a comment keeps its text and a moved card returns (T-620), and the card's
// page opens although its script file is lost once (T-621).
import type { ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { tasksRoutes } from '@lavin/api';
import { objectStore } from '@lavin/files';
import { disableRyukOnWindows, freePort, startSeaweed } from '@lavin/test-kit';
import { flowableClient } from '@lavin/workflow-facade';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import { addPerson, seedOrganization, type Organization } from './support/crm-stack.ts';
import { drag } from './support/drag.ts';
import { loseFiles } from './support/lose-files.ts';
import { LOST, loseNextAction } from './support/lost-actions.ts';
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
let seaweed: Awaited<ReturnType<typeof startSeaweed>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let org: Organization;
const user: RealmUser = { username: 'taskman1', password: randomBytes(12).toString('hex') };
const ids = {
  board: randomUUID(),
  main: randomUUID(),
  other: randomUUID(),
  me: '',
  teammate: '',
};
const titles = { main: 'آماده‌سازی گزارش ماهانه', other: 'جمع‌آوری داده‌ها' };

test.describe.configure({ mode: 'serial' });

// Only standalone cards here: nothing moves through the engine, so nothing listens there.
const idleEngine = () =>
  flowableClient({ baseUrl: 'http://127.0.0.1:9/flowable-rest', username: 'x', password: 'x' });

/** The board «کارهای پشتیبانی» with three columns and two cards of team A. */
async function seedBoard(assigneeId: string) {
  await pool.query(
    `INSERT INTO task.board (id, tenant_id, key, name, swimlane_by)
     VALUES ($1, $2, 'support', 'کارهای پشتیبانی', 'none')`,
    [ids.board, org.tenant],
  );
  const columns = [];
  for (const [position, name] of ['برای انجام', 'در حال انجام', 'انجام‌شده'].entries()) {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO task.board_column (board_id, key, name, position, is_terminal)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [ids.board, `c${position}`, name, position, position === 2],
    );
    columns.push(rows[0]?.id);
  }
  for (const [id, title] of [
    [ids.main, titles.main],
    [ids.other, titles.other],
  ] as const)
    await pool.query(
      `INSERT INTO task.task (id, tenant_id, board_id, column_id, kind, title, team_id, assignee_id)
       VALUES ($1, $2, $3, $4, 'standalone', $5, $6, $7)`,
      [id, org.tenant, ids.board, columns[0], title, org.teamA, assigneeId],
    );
}

async function seed() {
  org = await seedOrganization(pool, realm.secrets.tenantId);
  ids.me = await addPerson(pool, org, {
    subject: await createRealmUser(realm, user),
    username: user.username,
    role: 'support_supervisor',
    team: org.teamA,
  });
  ids.teammate = await addPerson(pool, org, {
    subject: randomUUID(),
    username: 'teammate1',
    role: 'support_agent',
    team: org.teamA,
  });
  await seedBoard(ids.me);
}

test.beforeAll(async () => {
  test.setTimeout(900_000);
  const port = await freePort();
  base = `http://localhost:${port}`;
  [realm, valkey, database, seaweed] = await Promise.all([
    startRealmStack({ LAVIN_WEB_URL: base }),
    startValkey(),
    startDatabase(),
    startSeaweed(),
  ]);
  const store = objectStore({ ...seaweed, bucket: 'lavin-files' });
  await store.ensureBucket();
  pool = new pg.Pool({ ...database.app, max: 6 });
  const files = { store, clamd: null };
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    tasksRoutes({ pool, audit, engine: idleEngine(), files }),
  ]);
  await seed();
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'task-page' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([
    database?.container.stop(),
    realm?.stop(),
    valkey?.container.stop(),
    seaweed?.stop(),
  ]);
});

const section = (page: Page, name: string) => page.getByRole('region', { name });
/** The caller's name as the profile holds it (taken from the token at sign-in). */
const myName = async () =>
  (
    await pool.query<{ display_name: string }>(
      'SELECT display_name FROM orgs.user_profile WHERE id = $1',
      [ids.me],
    )
  ).rows[0]?.display_name ?? '';

/** Waits until the card's forms post through React: a click before that sends the form natively,
 * which only reloads the page and loses what was typed (T-611; a quiet network is not enough). */
async function formsReady(page: Page) {
  await page.waitForLoadState('networkidle');
  await untilHydrated(page.getByRole('button', { name: 'ثبت یادداشت' }));
}

async function openTask(page: Page, id: string) {
  await signIn(page, `${base}/tasks/${id}`, realm, user);
  await formsReady(page);
}

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  const found = results.violations.map((entry) => ({
    id: entry.id,
    nodes: entry.nodes.map((node) => node.target.join(' ')),
  }));
  expect(found).toEqual([]);
}

test('the board card opens the task page with its facts', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/tasks/boards/${ids.board}`, realm, user);
  await page.waitForLoadState('networkidle');
  const details = page.getByRole('link', { name: `جزئیات کار «${titles.main}»` });
  await untilHydrated(details);
  // A navigation is safe to repeat: click again until the URL changes (a click lost while the board
  // hydrates left the page on the board until the test timed out).
  await expect(async () => {
    if (page.url().includes('/tasks/boards/')) await details.click();
    await page.waitForURL(`${base}/tasks/${ids.main}`, { timeout: 15_000 });
  }).toPass({ timeout: 90_000 });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(titles.main);
  await expect(page.getByRole('link', { name: 'بازگشت به برد «کارهای پشتیبانی»' })).toBeVisible();
  await expect(page.getByRole('definition').filter({ hasText: 'برای انجام' })).toBeVisible();
  await expect(page.getByRole('definition').filter({ hasText: await myName() })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expectNoAxeViolations(page);
});

test('a checklist step is added, ticked and still ticked after a reload', async ({ page }) => {
  test.setTimeout(120_000);
  await openTask(page, ids.main);
  const checklist = section(page, 'چک‌لیست');
  await checklist.getByLabel('گام تازه').fill('جمع کردن ارقام فروش');
  await checklist.getByRole('button', { name: 'افزودن گام' }).click();
  const step = checklist.getByRole('checkbox', { name: 'جمع کردن ارقام فروش' });
  await expect(step).not.toBeChecked();
  // Controlled by the server's copy: the box turns on when the saved step comes back.
  await step.click();
  await expect(step).toBeChecked();
  await expect(checklist.getByText('۱ از ۱ گام انجام شده')).toBeVisible();
  await page.reload();
  await expect(
    section(page, 'چک‌لیست').getByRole('checkbox', { name: 'جمع کردن ارقام فروش' }),
  ).toBeChecked();
});

test('a subtask is added and its link opens it', async ({ page }) => {
  test.setTimeout(120_000);
  await openTask(page, ids.main);
  const subtasks = section(page, 'زیرکارها');
  await subtasks.getByLabel('عنوان زیرکار').fill('بازبینی نمودارها');
  await subtasks.getByRole('button', { name: 'افزودن زیرکار' }).click();
  await subtasks.getByRole('link', { name: 'بازبینی نمودارها' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('بازبینی نمودارها');
  await expect(page.getByRole('link', { name: 'مشاهدهٔ کار والد' })).toHaveAttribute(
    'href',
    `/tasks/${ids.main}`,
  );
});

test('a dependency is linked, a cycle is refused and the link is removed', async ({ page }) => {
  test.setTimeout(180_000);
  await openTask(page, ids.main);
  let dependencies = section(page, 'پیش‌نیازها');
  await dependencies.getByLabel('کارت پیش‌نیاز').selectOption({ label: titles.other });
  await dependencies.getByRole('button', { name: 'افزودن پیش‌نیاز' }).click();
  await expect(dependencies.getByRole('link', { name: titles.other })).toBeVisible();
  await page.goto(`${base}/tasks/${ids.other}`);
  await formsReady(page);
  dependencies = section(page, 'پیش‌نیازها');
  await dependencies.getByLabel('کارت پیش‌نیاز').selectOption({ label: titles.main });
  await dependencies.getByRole('button', { name: 'افزودن پیش‌نیاز' }).click();
  await expect(dependencies.getByRole('alert')).toHaveText(
    'این پیوند وابستگی دوری می‌سازد: آن کار خودش منتظر این کارت است.',
  );
  await page.goto(`${base}/tasks/${ids.main}`);
  await page.waitForLoadState('networkidle');
  dependencies = section(page, 'پیش‌نیازها');
  const remove = dependencies.getByRole('button', { name: `برداشتن پیش‌نیاز «${titles.other}»` });
  await untilHydrated(remove);
  await remove.click();
  await expect(dependencies.getByText('پیش‌نیازی ندارد.')).toBeVisible({ timeout: 30_000 });
});

test('a comment mentions a teammate by name and asks to notify them', async ({ page }) => {
  test.setTimeout(120_000);
  await openTask(page, ids.main);
  const comments = section(page, 'یادداشت‌ها');
  await comments.getByLabel('یادداشت تازه').fill('لطفاً ارقام را تأیید کنید.');
  await comments.getByRole('checkbox', { name: 'teammate1' }).check();
  await comments.getByRole('button', { name: 'ثبت یادداشت' }).click();
  const posted = comments.getByRole('listitem').filter({ hasText: 'لطفاً ارقام را تأیید کنید.' });
  await expect(posted).toContainText(await myName());
  await expect(posted).toContainText('نام‌برده: teammate1');
  const { rows } = await pool.query<{ payload: { to_users: string[]; task_id: string } }>(
    "SELECT payload FROM evnt.outbox WHERE event_type = 'notification.requested.v1'",
  );
  expect(rows.map((row) => row.payload)).toEqual([
    expect.objectContaining({ to_users: [ids.teammate], task_id: ids.main }),
  ]);
});

test('a comment lost on the way keeps its text and is posted on the next try', async ({ page }) => {
  test.setTimeout(120_000);
  await openTask(page, ids.main);
  const comments = section(page, 'یادداشت‌ها');
  const text = comments.getByLabel('یادداشت تازه');
  const send = comments.getByRole('button', { name: 'ثبت یادداشت' });
  await text.fill('ارقام مهر هم اضافه شد.');
  await loseNextAction(page);
  await send.click();
  await expect(comments.getByRole('alert')).toHaveText(LOST);
  await expect(text).toHaveValue('ارقام مهر هم اضافه شد.');
  await send.click();
  await expect(
    comments.getByRole('listitem').filter({ hasText: 'ارقام مهر هم اضافه شد.' }),
  ).toHaveCount(1);
  await expect(text).toHaveValue('');
});

test('a card whose move is lost on the way returns and can be moved again', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, `${base}/tasks/boards/${ids.board}`, realm, user);
  // dnd-kit adds its screen-reader instructions only once the board is hydrated.
  await expect(page.locator('[id^="DndDescribedBy"]')).toBeAttached({ timeout: 60_000 });
  await page.waitForLoadState('networkidle');
  const cell = (index: number) => page.getByTestId('board-cell').nth(index);
  const card = (index: number) =>
    cell(index).getByTestId('task-card').filter({ hasText: titles.other });
  await loseNextAction(page);
  await drag(page, card(0).locator('[role="button"]'), cell(1));
  await expect(page.getByTestId('board-message')).toHaveText(LOST);
  await expect(card(0)).toBeVisible();
  await drag(page, card(0).locator('[role="button"]'), cell(1));
  await expect(page.getByTestId('board-message')).toContainText('منتقل شد');
  await expect(card(1)).toBeVisible();
});

test('the page of a card opens although its script is lost on the way there', async ({ page }) => {
  test.setTimeout(120_000);
  const requests = await loseFiles(page, /\/tasks\/(?:\[|%5B)id(?:\]|%5D)\/page-[^/]+\.js/iu, 1);
  await signIn(page, `${base}/tasks/boards/${ids.board}`, realm, user);
  const details = page.getByRole('link', { name: `جزئیات کار «${titles.main}»` });
  await untilHydrated(details);
  await page.evaluate(() => Object.assign(window, { samePage: true }));
  await details.click();
  await expect(page.getByRole('button', { name: 'ثبت یادداشت' })).toBeVisible({ timeout: 20_000 });
  await formsReady(page);
  expect([...requests.values()]).toEqual([2]);
  expect(await page.evaluate(() => 'samePage' in window)).toBe(true);
});

test('a file is uploaded, listed and downloaded', async ({ page }) => {
  test.setTimeout(120_000);
  await openTask(page, ids.main);
  const attachments = section(page, 'پیوست‌ها');
  const text = 'ارقام فروش آذر';
  await attachments.getByLabel('فایل پیوست').setInputFiles({
    name: 'گزارش.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(text),
  });
  await attachments.getByRole('button', { name: 'بارگذاری پیوست' }).click();
  // The first upload through the BFF relay route can be slow on a CI runner.
  await expect(attachments.getByRole('status')).toHaveText('پیوست بارگذاری شد.', {
    timeout: 60_000,
  });
  const download = page.waitForEvent('download');
  await attachments.getByRole('button', { name: 'دریافت «گزارش.txt»' }).click();
  const file = await download;
  expect(await readFile((await file.path()) ?? '', 'utf8')).toBe(text);
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expectNoAxeViolations(page);
});
