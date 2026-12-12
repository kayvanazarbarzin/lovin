// T-538 in a real browser against real Keycloak and the API on a migrated database: the rule
// editors offer the tenant's customer groups. An administrator gives the partners group its own
// discount limit (the sample shows the direct route for a partner and the manager's approval for
// everyone else) and saves the draft; picks a group in a decision table's group column; and writes
// an assignment rule (group → team → owner) that passes the setting's test and waits for a second
// administrator. axe finds nothing on the three editors.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { organizationRoutes, settingsRoutes, workflowRoutes } from '@lavin/api';
import { CATALOG, kekFromBytes, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { flowableClient } from '@lavin/workflow-facade';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startDatabase } from './support/api-stack.ts';
import {
  addPerson,
  seedOrganization,
  startCrmApi,
  type Organization,
} from './support/crm-stack.ts';
import { breakGlassSubject, signIn, startValkey, startWeb, stopWeb } from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let backend: Awaited<ReturnType<typeof startCrmApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let org: Organization;

test.describe.configure({ mode: 'serial' });

// Drafts are saved, validated and simulated without the engine; nothing is deployed here.
const idleEngine = () =>
  flowableClient({ baseUrl: 'http://127.0.0.1:9/flowable-rest', username: 'x', password: 'x' });

/** The break-glass user as super_admin, a sales agent in team B and two manual groups. */
async function seed() {
  org = await seedOrganization(pool, realm.secrets.tenantId);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local') RETURNING id`,
    [org.tenant, await breakGlassSubject(realm)],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'super_admin'`,
    [org.tenant, rows[0]?.id ?? ''],
  );
  const agent = {
    subject: randomUUID(),
    username: 'agent.b',
    role: 'sales_agent',
    team: org.teamB,
  };
  await addPerson(pool, org, agent);
  await pool.query(
    `INSERT INTO sale.customer_group (tenant_id, key, name, kind)
     VALUES ($1, 'partners', 'شرکای تجاری', 'manual'), ($1, 'vip', 'مشتریان ویژه', 'manual')`,
    [org.tenant],
  );
  await syncDefinitions(pool, CATALOG);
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
  backend = await startCrmApi(pool, realm.keycloakUrl, ({ pool: db, audit }) => [
    settingsRoutes({ pool: db, audit, kek, definitions: CATALOG }),
    organizationRoutes({ pool: db, audit }),
    workflowRoutes({ pool: db, audit, engine: idleEngine() }),
  ]);
  await seed();
  const name = 'crm-group-rules';
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: backend.api.url, name });
});

test.afterAll(async () => {
  stopWeb(web);
  await backend?.api.app.close();
  await pool?.end();
  await Promise.all([
    database?.container.stop(),
    backend?.corteza.stop(),
    realm?.stop(),
    valkey?.container.stop(),
  ]);
});

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  await page.waitForLoadState('networkidle');
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

test('the discount rule gives the partners group its own limit', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/settings/discounts`, realm);
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { name: 'قواعد و گردش تأیید تخفیف' })).toBeVisible();
  const group = page.getByLabel('گروه مشتری', { exact: true }).first();
  await expect(group.getByRole('option')).toHaveText([
    'همهٔ مشتریان',
    'شرکای تجاری',
    'مشتریان ویژه',
  ]);
  await group.selectOption({ label: 'شرکای تجاری' });
  await page.getByLabel('سقف تخفیف این بازه (درصد)').first().fill('۲۰');
  await page
    .getByLabel('مسیر گردش کار')
    .last()
    .selectOption({ label: 'ارجاع به مدیر فروش برای تأیید' });
  await page.getByLabel('آزمایش با درصد تخفیف').fill('۱۸');
  const sampleGroup = page.getByLabel('آزمایش با گروه مشتری');
  await sampleGroup.selectOption({ label: 'شرکای تجاری' });
  await expect(page.locator('output')).toHaveText('ارسال مستقیم پس از بررسی قاعده');
  await sampleGroup.selectOption({ label: 'همهٔ مشتریان' });
  await expect(page.locator('output')).toHaveText('ارجاع به مدیر فروش برای تأیید');
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  await expectNoAxeViolations(page);
  await page.getByRole('button', { name: 'ذخیرهٔ پیش‌نویس' }).click();
  // The saved draft reloads the form from the stored table: the group row comes back.
  await expect(page.getByText('نسخهٔ در حال بررسی: ۱')).toBeVisible();
  await expect(page.getByLabel('گروه مشتری', { exact: true }).first()).toHaveValue('partners');
});

test('a decision table column picks one of the customer groups', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/bpm/decisions`, realm);
  await page.waitForLoadState('networkidle');
  const cell = page.getByLabel('قاعده 1 — گروه مشتری');
  await expect(cell.getByRole('option')).toHaveText([
    'هر مشتری (-)',
    'شرکای تجاری',
    'مشتریان ویژه',
  ]);
  await cell.selectOption({ label: 'مشتریان ویژه' });
  await expect(cell).toHaveValue('"vip"');
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  await expectNoAxeViolations(page);
});

test('an assignment rule sends a group to a team and owner, after its test', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/settings/crm.assignment_rules`, realm);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'افزودن قاعده' }).click();
  const rule = page.getByRole('group', { name: 'قاعدهٔ ۱' });
  await rule.getByLabel('گروه مشتری').selectOption({ label: 'مشتریان ویژه' });
  await rule.getByLabel('تیم').selectOption({ label: 'تیم ب' });
  await rule.getByLabel('مسئول').selectOption({ label: 'agent.b' });
  await expectNoAxeViolations(page);
  await page.getByRole('button', { name: 'آزمون' }).click();
  await expect(page.getByText('آزمون با موفقیت انجام شد.')).toBeVisible();
  await page.getByRole('button', { name: 'ذخیره', exact: true }).click();
  await expect(page.getByText('تغییر ذخیره شد و منتظر تأیید کاربر دوم است.')).toBeVisible();
});
