// T-613 in a real browser against the live API and real Keycloak: a process admin (every team in scope)
// opens the report from the menu, reads how long the finished cards took in total, per team and per column, moves to
// a day without finished cards and corrects reversed days; before any board exists the page says so;
// a person without `tasks.task.view` is refused. axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { tasksRoutes } from '@lavin/api';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import { addPerson, seedOrganization, type Organization } from './support/crm-stack.ts';
import {
  createRealmUser,
  openNavGroup,
  signIn,
  startValkey,
  startWeb,
  stopWeb,
  untilHydrated,
} from './support/web-stack.ts';

disableRyukOnWindows();
test.describe.configure({ mode: 'serial', timeout: 120_000 });
const manager = { username: 'e2e.manager', password: 'Manager-Pass-2026' };
const auditor = { username: 'e2e.auditor', password: 'Auditor-Pass-2026' };
const HOUR = 3_600_000;
/** 10 Azar 1405, 11:30 in Tehran. */
const START = Date.parse('2026-12-01T08:00:00Z');
const at = (hours: number) => new Date(START + hours * HOUR);
const COLUMNS = ['todo', 'doing', 'done'] as const;
type ColumnKey = (typeof COLUMNS)[number];
const engine = { complete: () => Promise.reject(new Error('the report moves no card')) };
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let org: Organization;
const actor = { id: '' };

async function board(name: string) {
  const id = randomUUID();
  await pool.query('INSERT INTO task.board (id, tenant_id, key, name) VALUES ($1, $2, $3, $4)', [
    ...[id, org.tenant, `board-${id}`, name],
  ]);
  const columns = {} as Record<ColumnKey, string>;
  for (const [position, key] of COLUMNS.entries()) {
    columns[key] = randomUUID();
    await pool.query(
      `INSERT INTO task.board_column (id, board_id, key, name, position, is_terminal)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        ...[columns[key], id, key, { todo: 'در صف', doing: 'در دست', done: 'انجام‌شده' }[key]],
        ...[position, key === 'done'],
      ],
    );
  }
  return { id, columns };
}

/** A card created at `START` that entered «در دست» and then «انجام‌شده» after these hours. */
async function finished(
  { id, columns }: Awaited<ReturnType<typeof board>>,
  team: string,
  [started, ended]: [number, number],
) {
  const card = randomUUID();
  await pool.query(
    `INSERT INTO task.task (id, tenant_id, board_id, column_id, kind, title, team_id, created_at)
     VALUES ($1, $2, $3, $4, 'standalone', 'کارت آزمون', $5, $6)`,
    [card, org.tenant, id, columns.done, team, at(0)],
  );
  for (const [from, to, hours] of [
    ['todo', 'doing', started],
    ['doing', 'done', ended],
  ] as const)
    await pool.query(
      `INSERT INTO task.transition (task_id, from_column, to_column, actor_id, result, correlation_id, at)
       VALUES ($1, $2, $3, $4, 'accepted', $5, $6)`,
      [card, columns[from], columns[to], actor.id, randomUUID(), at(hours)],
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
  api = await startApi(pool, realm.keycloakUrl, (audit) => [tasksRoutes({ pool, audit, engine })]);
  org = await seedOrganization(pool, realm.secrets.tenantId);
  for (const [user, role] of [
    [manager, 'process_admin'],
    [auditor, 'security_admin'],
  ] as const) {
    const subject = await createRealmUser(realm, user);
    const id = await addPerson(pool, org, {
      ...{ subject, username: user.username, role, team: org.teamA },
    });
    if (user === manager) actor.id = id;
  }
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'task-flow' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

const row = (page: Page, table: string, name: string) =>
  page
    .getByRole('table', { name: table })
    .locator('tbody tr')
    .filter({ has: page.getByText(name, { exact: true }) });

async function chooseDays(page: Page, from: string, to: string) {
  const apply = page.getByRole('button', { name: 'اعمال فیلتر' });
  await untilHydrated(apply);
  for (const [label, day] of [
    ['از تاریخ', from],
    ['تا تاریخ', to],
  ] as const) {
    await page.getByLabel(label, { exact: true }).fill(day);
    await page.getByLabel(label, { exact: true }).press('Tab');
  }
  await apply.click();
}

test('before any board exists the page says so', async ({ page }) => {
  await signIn(page, `${base}/`, realm, manager);
  await openNavGroup(page, 'گزارش‌ها');
  await page.getByRole('link', { name: 'زمان انجام کارها' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('زمان انجام کارها');
  await expect(page.getByText('هیچ بردی تعریف نشده است.')).toBeVisible();
});

test('the figures of the finished cards, in total, per team and per column', async ({ page }) => {
  await board('برد خالی');
  const sales = await board('پیگیری فروش');
  await finished(sales, org.teamA, [1, 3]);
  await finished(sales, org.teamA, [2, 6]);
  await finished(sales, org.teamB, [27, 51]);
  await signIn(page, `${base}/analytics/tasks`, realm, manager);
  await expect(page.getByTestId('summary')).toContainText('هیچ کارتی در این برد تمام نشده است');
  await untilHydrated(page.getByRole('button', { name: 'اعمال فیلتر' }));
  await page.getByLabel('برد', { exact: true }).selectOption({ label: 'پیگیری فروش' });
  await chooseDays(page, '۱۴۰۵/۰۹/۱۰', '۱۴۰۵/۰۹/۱۲');
  await expect(page).toHaveURL(new RegExp(`board=${sales.id}`, 'u'));
  await expect(page.getByTestId('period')).toHaveText('از ۱۰ آذر ۱۴۰۵ تا ۱۲ آذر ۱۴۰۵');
  await expect(page.getByTestId('summary')).toContainText('۳ کارت در این بازه تمام شد');
  await expect(page.getByTestId('summary')).toContainText('حداکثر ۶ ساعت و ۸۵٪');

  const teams = 'زمان انجام به تفکیک تیم';
  await expect(row(page, teams, 'همهٔ تیم‌ها').getByRole('cell')).toHaveText([
    ...['۳', '۲۰ ساعت', '۶ ساعت', '۱ روز و ۱۴ ساعت'],
    ...['۱۰ ساعت', '۴ ساعت', '۱۸ ساعت'],
  ]);
  await expect(row(page, teams, 'تیم الف').getByRole('cell').nth(1)).toHaveText(
    '۴ ساعت و ۳۰ دقیقه',
  );
  await expect(row(page, teams, 'تیم ب').getByRole('cell').nth(4)).toHaveText('۱ روز');
  const columns = 'ماندن کارت‌ها در هر ستون';
  await expect(row(page, columns, 'در صف')).toContainText('۱۰ ساعت');
  await expect(row(page, columns, 'در دست')).toContainText('۱۰ ساعت');
  await expect(row(page, columns, 'انجام‌شده')).toHaveCount(0);
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);

  await chooseDays(page, '۱۴۰۵/۰۹/۰۱', '۱۴۰۵/۰۹/۰۵');
  await expect(page.getByTestId('summary')).toContainText('هیچ کارتی در این برد تمام نشده است');
  await expect(page.getByRole('table', { name: teams })).toHaveCount(0);
  await expect(row(page, columns, 'در صف')).toContainText('—');
});

test('reversed days are explained and can be corrected', async ({ page }) => {
  await signIn(page, `${base}/analytics/tasks`, realm, manager);
  await chooseDays(page, '۱۴۰۵/۰۹/۱۲', '۱۴۰۵/۰۹/۱۰');
  await expect(page.getByRole('main').getByRole('alert')).toContainText('پیش از «از تاریخ» است');
  await chooseDays(page, '۱۴۰۵/۰۹/۱۰', '۱۴۰۵/۰۹/۱۲');
  await expect(page.getByTestId('period')).toHaveText('از ۱۰ آذر ۱۴۰۵ تا ۱۲ آذر ۱۴۰۵');
});

test('a person without the permission sees no link and is refused', async ({ page }) => {
  await signIn(page, `${base}/analytics/tasks`, realm, auditor);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('زمان انجام کارها');
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByRole('navigation').locator('a[href="/analytics/tasks"]')).toHaveCount(0);
});
