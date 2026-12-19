// T-568 in a real browser against real Keycloak: a support agent's header bell counts their unread
// in-app notifications; the «اعلان‌ها» page lists them, marks one read (the bell drops), shows a new
// one without a reload (the bell counts it) and opens an escalated case at the case page. The
// channel form refuses Bale without a chat id and keeps one that has it. axe finds nothing.
// T-570: the bell is live on every page; two tabs share one stream (only the first tab opens it).
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { notifyRoutes, supportRoutes } from '@lavin/api';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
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
const escalated = { id: randomUUID(), title: 'شکایت از تأخیر تحویل' };
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let org: Organization;
let agentId: string;
const agent: RealmUser = { username: 'notified1', password: randomBytes(12).toString('hex') };
const ids = { case: randomUUID(), call: randomUUID(), task: randomUUID(), live: randomUUID() };

test.describe.configure({ mode: 'serial' });

/** An in-app notification of the agent, unread, created now. */
async function addNotification(input: { id: string; template: string; params: object }) {
  await pool.query(
    `INSERT INTO chnl.notification
       (id, tenant_id, request_event_id, user_id, channel, template, params, status, created_at)
     VALUES ($1, $2, $3, $4, 'in_app', $5, $6, 'delivered', now())`,
    [input.id, org.tenant, randomUUID(), agentId, input.template, input.params],
  );
}

/** The agent, a case assigned to them, and two unread notifications (an escalation, a call). */
async function seedAgent() {
  org = await seedOrganization(pool, realm.secrets.tenantId);
  agentId = await addPerson(pool, org, {
    subject: await createRealmUser(realm, agent),
    username: agent.username,
    role: 'support_agent',
    team: org.teamA,
  });
  await pool.query(
    `INSERT INTO care.ticket (id, tenant_id, title, source, status, assignee_id, team_id,
                              business_unit_id, severity)
     VALUES ($1, $2, $3, 'phone', 'assigned', $4, $5, $6, 'high')`,
    [escalated.id, org.tenant, escalated.title, agentId, org.teamA, org.unit],
  );
  await addNotification({
    id: ids.case,
    template: 'case.escalated',
    params: { case_id: escalated.id },
  });
  await addNotification({ id: ids.call, template: 'call.monitored', params: {} });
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
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    notifyRoutes({ pool, audit }),
    supportRoutes({ pool, audit }),
  ]);
  await seedAgent();
  web = await startWeb({
    port,
    base,
    realm,
    cache: valkey,
    apiUrl: api.url,
    name: 'notifications',
  });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

const bell = (page: Page) => page.getByTestId('notification-bell');
const items = (page: Page) =>
  page.getByRole('list', { name: 'فهرست اعلان‌ها' }).getByRole('listitem');
const item = (page: Page, subject: string) => items(page).filter({ hasText: subject });
const readAt = async (id: string) =>
  (
    await pool.query<{ read_at: Date | null }>(
      'SELECT read_at FROM chnl.notification WHERE id = $1',
      [id],
    )
  ).rows[0]?.read_at ?? null;

/** Opens the page and waits until its live stream is connected (the list is hydrated then). */
async function openPage(page: Page) {
  const stream = page.waitForResponse((response) =>
    response.url().endsWith('/notifications/stream'),
  );
  await signIn(page, `${base}/notifications`, realm, agent);
  await expect(page.getByRole('heading', { level: 1, name: 'اعلان‌ها' })).toBeVisible();
  await stream;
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

test('the bell counts unread notifications and the page lists them', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/`, realm, agent);
  await page.waitForLoadState('networkidle');
  await expect(bell(page)).toHaveAttribute('aria-label', 'اعلان‌ها، ۲ خوانده‌نشده');
  await page.getByRole('link', { name: 'اعلان‌ها', exact: true }).click();
  await page.waitForURL(`${base}/notifications`);
  await expect(items(page)).toHaveCount(2);
  await expect(item(page, 'ارجاع پرونده به سرپرست')).toBeVisible();
  await expect(item(page, 'سرپرست به تماس شما وصل شد')).toBeVisible();
  await expectNoAxeViolations(page);
});

test('marking one read lowers the bell', async ({ page }) => {
  test.setTimeout(120_000);
  await openPage(page);
  await item(page, 'سرپرست به تماس شما وصل شد').getByRole('button', { name: 'خوانده شد' }).click();
  await expect(bell(page)).toHaveAttribute('aria-label', 'اعلان‌ها، ۱ خوانده‌نشده');
  await expect(
    item(page, 'سرپرست به تماس شما وصل شد').getByRole('button', { name: 'خوانده شد' }),
  ).toHaveCount(0);
  expect(await readAt(ids.call)).not.toBeNull();
});

test('a new notification appears without a reload and the bell counts it', async ({ page }) => {
  test.setTimeout(120_000);
  await openPage(page);
  await addNotification({
    id: ids.task,
    template: 'task.mentioned',
    params: { task_id: randomUUID() },
  });
  // The fan-out wakes the stream with NOTIFY; repeat it until the open stream has listened.
  await expect(async () => {
    await pool.query('SELECT pg_notify($1, $2)', ['chnl_notification', agentId]);
    await expect(item(page, 'نام شما در یک کار آمد')).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  await expect(bell(page)).toHaveAttribute('aria-label', 'اعلان‌ها، ۲ خوانده‌نشده');
});

test('opening an escalated case marks it read and shows the case page', async ({ page }) => {
  test.setTimeout(120_000);
  await openPage(page);
  await item(page, 'ارجاع پرونده به سرپرست').getByRole('button', { name: 'مشاهده' }).click();
  await page.waitForURL(`${base}/support/cases/${escalated.id}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(escalated.title);
  expect(await readAt(ids.case)).not.toBeNull();
  await expect(bell(page)).toHaveAttribute('aria-label', 'اعلان‌ها، ۱ خوانده‌نشده');
});

test('Bale needs a chat id; channels with one are kept', async ({ page }) => {
  test.setTimeout(120_000);
  await openPage(page);
  const form = page.getByRole('form', { name: 'کانال‌های اعلان' });
  await form.getByRole('checkbox', { name: 'بله' }).check();
  await form.getByRole('button', { name: 'ذخیرهٔ کانال‌ها' }).click();
  await expect(form.getByRole('alert')).toHaveText('برای اعلان در بله، شناسهٔ گفتگو را وارد کنید.');
  await form.getByRole('checkbox', { name: 'بله' }).check();
  await form.getByLabel('شناسهٔ گفتگوی بله').fill('۱۲۳۴۵');
  await form.getByRole('button', { name: 'ذخیرهٔ کانال‌ها' }).click();
  await expect(form.getByRole('status')).toHaveText('کانال‌های اعلان ذخیره شد.');
  await page.reload();
  await expect(form.getByRole('checkbox', { name: 'بله' })).toBeChecked();
  await expect(form.getByLabel('شناسهٔ گفتگوی بله')).toHaveValue('12345');
  await expectNoAxeViolations(page);
});

test('the bell is live on other pages, in two tabs over one stream', async ({ page, context }) => {
  test.setTimeout(180_000);
  const streams: string[] = [];
  const first = page.waitForResponse((response) =>
    response.url().endsWith('/notifications/stream'),
  );
  await signIn(page, `${base}/`, realm, agent);
  await first;
  const second = await context.newPage();
  second.on('request', (request) => {
    if (request.url().endsWith('/notifications/stream')) streams.push(request.url());
  });
  await second.goto(`${base}/support/cases/${escalated.id}`);
  await expect(second.getByRole('heading', { level: 1 })).toContainText(escalated.title);
  await expect(bell(second)).toHaveAttribute('aria-label', 'اعلان‌ها، ۱ خوانده‌نشده');
  // Each notification is broadcast once, so the second tab must already listen: its feed opens the
  // channel before it queues for the lock the first tab holds. `networkidle` came before hydration
  // on a slow CI runner and the tab missed the broadcast.
  await expect
    .poll(
      () =>
        second.evaluate(async () => {
          const { pending = [] } = await navigator.locks.query();
          return pending.filter((lock) => lock.name === 'lavin-notifications').length;
        }),
      { timeout: 60_000 },
    )
    .toBeGreaterThan(0);
  await addNotification({ id: ids.live, template: 'call.monitored', params: {} });
  await expect(async () => {
    await pool.query('SELECT pg_notify($1, $2)', ['chnl_notification', agentId]);
    await expect(bell(second)).toHaveAttribute('aria-label', 'اعلان‌ها، ۲ خوانده‌نشده', {
      timeout: 1_000,
    });
  }).toPass({ timeout: 30_000 });
  await expect(bell(page)).toHaveAttribute('aria-label', 'اعلان‌ها، ۲ خوانده‌نشده');
  expect(streams).toEqual([]);
});
