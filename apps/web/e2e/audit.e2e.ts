// T-612 in a real browser against the live API and real Keycloak: a security admin opens the audit
// log from the menu, reads who did what in Persian words with names, pages back, narrows the list by
// record type, days, person and request, and follows a user page to that person's events; a person
// without `admin.audit.read` sees no link and is refused. axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { iamRoutes } from '@lavin/api';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import { addPerson, seedOrganization } from './support/crm-stack.ts';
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
const auditor = { username: 'e2e.auditor', password: 'Auditor-Pass-2026' };
const agent = { username: 'e2e.agent', password: 'Agent-Pass-2026' };
const REQUEST = randomUUID();
const LEAD = randomUUID();
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let tenant: string;
const people = { auditor: '', agent: '' };

interface Seed {
  actor: [type: 'user' | 'system', id: string];
  action: string;
  entity: [type: string, id: string | null];
  outcome?: 'success' | 'denied';
  changes?: Record<string, unknown>;
  at?: string;
  request?: string;
}
const record = (event: Seed) =>
  pool.query(
    `INSERT INTO logs.audit_event (tenant_id, actor_type, actor_id, action, entity_type, entity_id,
       outcome, changes, correlation_id, occurred_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, coalesce($10::timestamptz, now()))`,
    [
      ...[tenant, ...event.actor, event.action, ...event.entity, event.outcome ?? 'success'],
      ...[event.changes ?? {}, event.request ?? randomUUID(), event.at ?? null],
    ],
  );

/** Oldest first: a refusal on 10 Azar 1405, a system event, 55 setting changes, a lead edit. */
async function seed() {
  const org = await seedOrganization(pool, tenant);
  for (const [key, user, role] of [
    ['auditor', auditor, 'security_admin'],
    ['agent', agent, 'sales_agent'],
  ] as const)
    people[key] = await addPerson(pool, org, {
      ...{ subject: await createRealmUser(realm, user), username: user.username },
      ...{ role, team: org.teamA },
    });
  const byAgent = ['user', people.agent] as Seed['actor'];
  await record({
    ...{ actor: byAgent, action: 'crm.lead.view', entity: ['crm.lead', LEAD] },
    ...{ outcome: 'denied', at: '2026-12-01T08:00:00Z', request: REQUEST },
  });
  await record({
    ...{ actor: ['system', 'break-glass-watch'], action: 'auth.break_glass.sign_in' },
    ...{ entity: ['break_glass', null], at: '2026-12-02T08:00:00Z' },
  });
  for (let index = 0; index < 55; index += 1)
    await record({
      ...{ actor: ['user', people.auditor], action: 'admin.settings.change' },
      entity: ['setting', `demo.setting_${index}`],
    });
  await record({
    ...{ actor: byAgent, action: 'crm.lead.edit', entity: ['lead', LEAD] },
    changes: { fields: ['status'], phone: '[REDACTED]' },
  });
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
  tenant = realm.secrets.tenantId;
  pool = new pg.Pool({ ...database.app, max: 4 });
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    iamRoutes({ pool, audit, directory: realm.directory }),
  ]);
  await seed();
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'audit' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

const rows = (page: Page) => page.getByRole('table').locator('tbody tr');
const nameOf = async (id: string) =>
  (
    await pool.query<{ display_name: string }>(
      'SELECT display_name FROM orgs.user_profile WHERE id = $1',
      [id],
    )
  ).rows[0]?.display_name ?? '';

test('a security admin reads the log from the menu and pages back', async ({ page }) => {
  await signIn(page, `${base}/`, realm, auditor);
  await openNavGroup(page, 'مدیریت سامانه');
  await page.getByRole('link', { name: 'گزارش رویدادها' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('گزارش رویدادها');
  const edit = rows(page).filter({ hasText: 'سرنخ: ویرایش' });
  await expect(edit).toContainText(await nameOf(people.agent));
  await expect(edit).toContainText('انجام شد');
  await edit.getByText('جزئیات', { exact: true }).click();
  await expect(edit.getByRole('definition').filter({ hasText: 'ثبت نشده' })).toBeVisible();
  await expect(rows(page)).toHaveCount(50);
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);

  await page.getByRole('link', { name: 'رویدادهای قدیمی‌تر' }).click();
  await expect(page).toHaveURL(/cursor=/u);
  const refused = rows(page).filter({ hasText: 'سرنخ: مشاهده' });
  await expect(refused).toContainText('رد شد');
  await expect(rows(page).filter({ hasText: 'حساب اضطراری: ورود' })).toContainText('سامانه');
  await expect(page.getByRole('link', { name: 'رویدادهای قدیمی‌تر' })).toHaveCount(0);
});

test('the list narrows by record type, days, person and request', async ({ page }) => {
  await signIn(page, `${base}/admin/audit`, realm, auditor);
  const apply = page.getByRole('button', { name: 'اعمال فیلتر' });
  await untilHydrated(apply);
  await page.getByLabel('نوع رکورد').selectOption({ label: 'سرنخ' });
  await apply.click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText('سرنخ: ویرایش');

  await page.goto(`${base}/admin/audit`);
  await untilHydrated(apply);
  for (const label of ['از تاریخ', 'تا تاریخ']) {
    await page.getByLabel(label, { exact: true }).fill('۱۴۰۵/۰۹/۱۰');
    await page.getByLabel(label, { exact: true }).press('Tab');
  }
  await apply.click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText('سرنخ: مشاهده');

  await rows(page).getByText('جزئیات', { exact: true }).click();
  await rows(page).getByRole('link', { name: 'رویدادهای همین درخواست' }).click();
  await expect(page.getByTestId('narrowed')).toContainText(REQUEST);
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole('link', { name: 'نمایش همهٔ رویدادها' }).click();
  await expect(rows(page)).toHaveCount(50);
});

test("a user's page leads to that person's events", async ({ page }) => {
  await signIn(page, `${base}/admin/users/${people.agent}`, realm, auditor);
  await page.getByRole('link', { name: 'رویدادهای این کاربر' }).click();
  await expect(page.getByTestId('narrowed')).toContainText(await nameOf(people.agent));
  await expect(rows(page).filter({ hasText: 'سرنخ: ویرایش' })).toHaveCount(1);
  await expect(rows(page).filter({ hasText: 'تنظیم سامانه' })).toHaveCount(0);
});

test('a person without the permission sees no link and is refused', async ({ page }) => {
  await signIn(page, `${base}/admin/audit`, realm, agent);
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('گزارش رویدادها');
  await expect(page.getByRole('navigation').locator('a[href="/admin/audit"]')).toHaveCount(0);
});
