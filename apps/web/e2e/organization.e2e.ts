// T-348 in a real browser against real Keycloak: the break-glass super admin builds a business
// unit with a team on /admin/organization, adds a user to the team as its lead, then creates a
// work calendar and adds Thursday to its week (version 2). Each step is checked in the database;
// axe finds nothing on the organization page or the team page.
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { iamRoutes, organizationRoutes } from '@lavin/api';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import { LOST, loseNextAction } from './support/lost-actions.ts';
import { breakGlassSubject, signIn, startValkey, startWeb, stopWeb } from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let userId: string;

/** Tenant with the break-glass user as super_admin and one local user to place in a team. */
async function seed(tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local'), ($1, $3, 'e2e.agent', 'کاربر آزمون', 'local')
     RETURNING id`,
    [tenant, await breakGlassSubject(realm), randomUUID()],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'super_admin'`,
    [tenant, rows[0]?.id ?? ''],
  );
  userId = rows[1]?.id ?? '';
}

async function expectNoAxeViolations(page: Page) {
  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  await page.waitForLoadState('networkidle');
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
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
    iamRoutes({ pool, audit, directory: realm.directory }),
    organizationRoutes({ pool, audit }),
  ]);
  await seed(realm.secrets.tenantId);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'organization' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

test('organization: a unit, a team with its lead', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/organization`, realm);
  await expectNoAxeViolations(page);

  const newUnit = page.getByRole('form', { name: 'واحد تازه' });
  await newUnit.getByRole('textbox', { name: 'واحد تازه' }).fill('فروش');
  await newUnit.getByRole('button', { name: 'افزودن' }).click();
  await expect(page.getByRole('link', { name: 'فروش', exact: true })).toBeVisible();

  const newTeam = page.getByRole('form', { name: 'تیم تازه' });
  await newTeam.getByLabel('واحد سازمانی').selectOption({ label: 'فروش' });
  await newTeam.getByRole('textbox', { name: 'تیم تازه' }).fill('فروش تهران');
  await newTeam.getByRole('button', { name: 'افزودن' }).click();
  await page.getByRole('link', { name: 'فروش تهران' }).click();
  await page.waitForURL(/\/admin\/organization\/teams\/[0-9a-f-]{36}$/u);
  await page.waitForLoadState('networkidle');

  await page.getByRole('checkbox', { name: 'سرپرست', exact: true }).check();
  await page.getByLabel('جست‌وجوی کاربر').fill('e2e.agent');
  await page.getByRole('button', { name: 'انتخاب کاربر آزمون' }).click();
  await expect(page.getByText('اعضا به‌روز شد.')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'سرپرست بودن کاربر آزمون' })).toBeChecked();
  await expectNoAxeViolations(page);

  const { rows } = await pool.query<{ team: string; is_lead: boolean }>(
    `SELECT t.name AS team, m.is_lead FROM orgs.team_member m JOIN orgs.team t ON t.id = m.team_id
      WHERE m.user_id = $1`,
    [userId],
  );
  expect(rows).toEqual([{ team: 'فروش تهران', is_lead: true }]);
});

test('organization: a change lost on the way keeps the page and is saved on the next try', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/organization`, realm);
  await page.waitForLoadState('networkidle');
  const newUnit = page.getByRole('form', { name: 'واحد تازه' });
  const name = newUnit.getByRole('textbox', { name: 'واحد تازه' });
  await name.fill('پشتیبانی');
  await loseNextAction(page);
  await newUnit.getByRole('button', { name: 'افزودن' }).click();
  await expect(page.getByText(LOST)).toBeVisible();
  await expect(name).toHaveValue('پشتیبانی');
  await newUnit.getByRole('button', { name: 'افزودن' }).click();
  await expect(page.getByRole('link', { name: 'پشتیبانی', exact: true })).toBeVisible();
});

test('organization: a work calendar and its second version', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/organization`, realm);
  await page.waitForLoadState('networkidle');

  const created = page.getByRole('form', { name: 'تقویم تازه' });
  await created.getByRole('textbox', { name: 'نام', exact: true }).fill('تقویم اداری');
  await created.getByRole('button', { name: 'ذخیرهٔ تقویم' }).click();

  const first = page.getByRole('form', { name: 'تقویم اداری · نسخهٔ ۱' });
  await first.getByRole('checkbox', { name: 'پنجشنبه' }).check();
  await first.getByRole('button', { name: 'ذخیرهٔ تقویم' }).click();
  await expect(page.getByRole('form', { name: 'تقویم اداری · نسخهٔ ۲' })).toBeVisible();

  const { rows } = await pool.query<{ version: number; work_week: number[] }>(
    "SELECT version, work_week::int[] AS work_week FROM orgs.work_calendar WHERE name = 'تقویم اداری'",
  );
  expect(rows).toEqual([{ version: 2, work_week: [0, 1, 2, 3, 4, 6] }]);
});
