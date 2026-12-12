// T-505 in a real browser against real Keycloak and the marketing and content APIs, with
// `feature.marketing.ads` on: a marketing manager adds a Yektanet ad account and an ad set for the
// seeded campaign, imports the platform's daily report (CSV with Persian digits and one estimated
// row) and sees the campaign's Yektanet channel with spend 2,000,000 labelled «برآوردی», CPL
// 1,000,000 for the two seeded leads, and the model switch to last touch. axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { contentRoutes, marketingRoutes } from '@lavin/api';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import {
  createRealmUser,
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
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let tenant: string;
const unit = randomUUID();
const manager: RealmUser = { username: 'ads1', password: randomBytes(12).toString('hex') };

test.describe.configure({ mode: 'serial' });

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

/** Campaign «کمپین یکتانت» and two of its leads that came from Yektanet ads. */
async function seedCampaign(user: string) {
  const period = ['2026-12-01T00:00:00Z', '2027-03-01T00:00:00Z'];
  const workspace = await one(
    `INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, owner_id, starts_at, ends_at)
     VALUES ($1, $2, 'زمستان', $3, $4, $5) RETURNING id`,
    [tenant, unit, user, ...period],
  );
  const campaign = await one(
    `INSERT INTO mktg.campaign (tenant_id, business_unit_id, workspace_id, owner_id, name,
       starts_at, ends_at) VALUES ($1, $2, $3, $4, 'کمپین یکتانت', $5, $6) RETURNING id`,
    [tenant, unit, workspace, user, ...period],
  );
  for (const id of ['501', '502'])
    await pool.query(
      `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, fields, changed_at)
       VALUES ($1, 'lead', $2, 1, $3, now())`,
      [tenant, id, { status: 'new', campaign_id: campaign, utm_source: 'yektanet' }],
    );
}

/** Unit with a brand, a marketing manager and the flag on, then the campaign. */
async function seed(subject: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  await pool.query(
    "INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'برند بهار')",
    [tenant, unit],
  );
  const user = await one(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source,
       business_unit_id) VALUES ($1, $2, $3, $3, 'local', $4) RETURNING id`,
    [tenant, subject, manager.username, unit],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'business_unit', $3 FROM auth.role
      WHERE tenant_id IS NULL AND key = 'marketing_manager'`,
    [tenant, user, unit],
  );
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.marketing.ads', $1, 'prod', 'true', 1, 'active', $2)`,
    [tenant, user],
  );
  await seedCampaign(user);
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
  tenant = realm.secrets.tenantId;
  await syncDefinitions(pool, CATALOG);
  await seed(await createRealmUser(realm, manager));
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    contentRoutes({ pool, audit }),
    marketingRoutes({ pool, audit, webUrl: base }),
  ]);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'ads' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([realm?.stop(), valkey?.container.stop(), database?.container.stop()]);
});

const hydrated = (page: Page) => page.waitForLoadState('networkidle');

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

const REPORT = [
  'تاریخ,شناسه تبلیغ,عنوان تبلیغ,هزینه,نمایش,کلیک,برآورد',
  '۱۴۰۵/۱۰/۰۱,ad-7,بنر,"۱٬۲۰۰٬۰۰۰",۱۰۰۰,۲۰,بله',
  '1405/10/02,ad-7,بنر,800000,500,10,',
].join('\n');

test('a marketer imports a Yektanet report and reads the labelled ad report', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/marketing/ads`, realm, manager);
  await hydrated(page);
  await expect(page.getByRole('heading', { name: 'تبلیغات و هزینهٔ جذب' })).toBeVisible();
  const account = page.getByRole('form', { name: 'حساب تبلیغاتی تازه' });
  await account.getByLabel('شناسهٔ حساب در پلتفرم').fill('YK-1');
  await account.getByLabel('نام حساب').fill('یکتانت اصلی');
  await account.getByRole('button', { name: 'ثبت حساب' }).click();
  await expect(page.getByRole('listitem').getByText('یکتانت اصلی')).toBeVisible({
    timeout: 30_000,
  });
  const set = page.getByRole('form', { name: 'مجموعهٔ تبلیغ تازه' });
  await set.getByLabel('شناسهٔ مجموعه در پلتفرم').fill('ad-7');
  await set.getByLabel('نام مجموعه').fill('بنر زمستانه');
  await set.getByRole('button', { name: 'ثبت مجموعه' }).click();
  await expect(page.getByRole('listitem').getByText('بنر زمستانه')).toBeVisible({
    timeout: 30_000,
  });
  const upload = page.getByRole('form', { name: 'ورود گزارش روزانهٔ یکتانت اصلی' });
  await upload.getByLabel('فایل گزارش روزانه (CSV)').setInputFiles({
    name: 'yektanet.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(REPORT, 'utf8'),
  });
  await upload.getByRole('button', { name: 'ورود فایل' }).click();
  await expect(upload.getByRole('status')).toContainText(/ردیف خوانده شد/u, { timeout: 30_000 });
  const row = page.getByRole('row', { name: /^yektanet/u });
  await expect(row).toContainText('۲٬۰۰۰٬۰۰۰', { timeout: 30_000 });
  await expect(row).toContainText('برآوردی');
  await expect(row).toContainText('۱٬۰۰۰٬۰۰۰');
  await expectNoAxeViolations(page);
  await page.getByLabel('مدل انتساب').selectOption('last_touch');
  await page.getByRole('button', { name: 'نمایش', exact: true }).click();
  await expect(page).toHaveURL(/model=last_touch/u);
  await hydrated(page);
  await expectNoAxeViolations(page);
});
