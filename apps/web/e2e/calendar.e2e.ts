// T-323 in a real browser against real Keycloak and the calendar + marketing API: the month view of
// Esfand 1405 ends on day 29 and shows Nowruz (1 Farvardin 1406) in its last week, touchpoints sit
// on their Tehran days, a pointer drag in the right-to-left grid moves a touchpoint two days on
// (through its PATCH, keeping its time of day), the kanban view lists the stages, and axe finds
// nothing.
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { calendarRoutes, contentRoutes, marketingRoutes } from '@lavin/api';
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
const campaign = randomUUID();
/** 1405-12-29 10:00 and 1406-01-01 10:00 in Tehran (UTC+03:30). */
const ESFAND_29 = '2027-03-20T06:30:00.000Z';
const NOWRUZ = '2027-03-21T06:30:00.000Z';
const touchpoints = { esfand: randomUUID(), nowruz: randomUUID() };

test.describe.configure({ mode: 'serial' });

async function seedPeople(tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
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
  return String(rows[0]?.id);
}

/** A campaign around Nowruz with a Bale touchpoint on the last day of Esfand and one on Nowruz. */
async function seedCampaign(tenant: string, owner: string) {
  const period = ['2027-03-01T00:00:00Z', '2027-04-30T00:00:00Z'];
  const workspace = await pool.query<{ id: string }>(
    `INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, owner_id, starts_at, ends_at)
     VALUES ($1, $2, 'نوروز ۱۴۰۶', $3, $4, $5) RETURNING id`,
    [tenant, unit, owner, ...period],
  );
  await pool.query(
    `INSERT INTO mktg.campaign (id, tenant_id, business_unit_id, workspace_id, owner_id, name,
       starts_at, ends_at) VALUES ($1, $2, $3, $4, $5, 'کمپین نوروز', $6, $7)`,
    [campaign, tenant, unit, workspace.rows[0]?.id, owner, ...period],
  );
  for (const [id, at] of [
    [touchpoints.esfand, ESFAND_29],
    [touchpoints.nowruz, NOWRUZ],
  ])
    await pool.query(
      `INSERT INTO mktg.touchpoint (id, tenant_id, business_unit_id, campaign_id, channel, scheduled_at)
       VALUES ($1, $2, $3, $4, 'bale', $5)`,
      [id, tenant, unit, campaign, at],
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
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    contentRoutes({ pool, audit }),
    marketingRoutes({ pool, audit, webUrl: base }),
    calendarRoutes({ pool, audit }),
  ]);
  const owner = await seedPeople(realm.secrets.tenantId);
  await seedCampaign(realm.secrets.tenantId, owner);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'calendar' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

const hydrated = (page: Page) => page.waitForLoadState('networkidle');
const cell = (page: Page, date: string) =>
  page.locator(`[data-testid="calendar-day"][data-date="${date}"]`);
const chip = (root: Locator, id: string) =>
  root.locator(`[data-testid="calendar-item"][data-item-id="${id}"]`);

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

/** A pointer drag with intermediate moves, as dnd-kit's PointerSensor needs. */
async function drag(page: Page, source: Locator, target: Locator) {
  const from = await source.boundingBox();
  const to = await target.boundingBox();
  if (!from || !to) throw new Error('not visible');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 - 10, from.y + from.height / 2, { steps: 5 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 15 });
  await page.mouse.up();
}

test('month view around Nowruz shows the right Jalali days; axe 0', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/calendar?view=month&date=1405-12-01`, realm);
  await hydrated(page);
  await expect(page.getByTestId('calendar-month')).toHaveText('اسفند ۱۴۰۵');
  await expect(cell(page, '1405-12-30')).toHaveCount(0); // 1405 is not a leap year
  await expect(cell(page, '1405-12-29')).toContainText('۲۹ اسفند ۱۴۰۵');
  await expect(cell(page, '1406-01-01')).toContainText('۱ فروردین ۱۴۰۶');
  await expect(chip(cell(page, '1405-12-29'), touchpoints.esfand)).toContainText('۱۰:۰۰');
  await expect(chip(cell(page, '1406-01-01'), touchpoints.nowruz)).toContainText('کمپین نوروز');
  await expectNoAxeViolations(page);
});

test('dragging in the right-to-left grid moves the touchpoint by its owner API', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/calendar?view=month&date=1405-12-01`, realm);
  await hydrated(page);
  const source = cell(page, '1405-12-29'); // Saturday: the week's first day, on the right
  const target = cell(page, '1406-01-02'); // Monday of the same week, to its left
  // The last row starts below the fold; centred, the drag stays clear of dnd-kit's auto-scroll edge.
  await source.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const [from, to] = [await source.boundingBox(), await target.boundingBox()];
  expect((to?.x ?? 0) < (from?.x ?? 0)).toBe(true);
  await drag(page, chip(source, touchpoints.esfand).locator('[role="button"]'), target);
  await expect(page.getByTestId('calendar-message')).toContainText('منتقل شد');
  await expect(chip(target, touchpoints.esfand)).toBeVisible();
  const { rows } = await pool.query<{ scheduled_at: Date; version: string }>(
    'SELECT scheduled_at, version FROM mktg.touchpoint WHERE id = $1',
    [touchpoints.esfand],
  );
  expect(rows[0]?.scheduled_at.toISOString()).toBe('2027-03-22T06:30:00.000Z'); // same 10:00
  expect(rows[0]?.version).toBe('2');
});

test('the editorial kanban lists items by stage; axe 0', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/calendar?view=kanban&date=1405-12-01`, realm);
  await hydrated(page);
  const planned = page.getByRole('region', { name: 'برنامه‌ریزی‌شده' });
  await expect(planned.getByText('کمپین نوروز')).toHaveCount(2); // both still planned
  await expectNoAxeViolations(page);
});
