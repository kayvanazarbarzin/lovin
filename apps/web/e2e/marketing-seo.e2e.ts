// T-512 and T-513 in a real browser against real Keycloak and the marketing API, with
// `feature.marketing.seo` on: the public landing page carries the canonical, hreflang and JSON-LD
// the audit checks and `/sitemap.xml` lists both public pages; a marketing manager runs the SEO
// audit, reads the findings with their fixes and gives both pages the same keyword, which warns of
// the overlap. axe finds nothing on the report.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { marketingRoutes } from '@lavin/api';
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
const code = 'SeoPage001';
const second = 'SeoPage002';
const manager: RealmUser = { username: 'seo1', password: randomBytes(12).toString('hex') };

test.describe.configure({ mode: 'serial' });

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

/** An approved landing page with a short first paragraph and an image without alt text. */
async function seedLanding(user: string) {
  const brand = await one(
    "INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'برند') RETURNING id",
    [tenant, unit],
  );
  const draft = await one(
    `INSERT INTO cntn.draft (tenant_id, business_unit_id, brand_id, format, title, owner_id)
     VALUES ($1, $2, $3, 'landing', 'ثبت‌نام در جشنوارهٔ نوروزی فروشگاه', $4) RETURNING id`,
    [tenant, unit, brand, user],
  );
  const blocks = [
    { type: 'paragraph', dir: 'auto', text: 'تخفیف ویژه.', asset_id: null },
    { type: 'image', dir: 'auto', text: '', asset_id: randomUUID() },
  ];
  await pool.query(
    `INSERT INTO cntn.draft_version (draft_id, number, tenant_id, body, created_by)
     VALUES ($1, 1, $2, $3, $4)`,
    [draft, tenant, { blocks }, user],
  );
  await pool.query(
    `INSERT INTO cntn.review (tenant_id, draft_id, version_number, status, submitted_by)
     VALUES ($1, $2, 1, 'approved', $3)`,
    [tenant, draft, user],
  );
  return draft;
}

async function seedCampaign(user: string) {
  const period = ['2026-12-01T00:00:00Z', '2027-06-01T00:00:00Z'];
  const workspace = await one(
    `INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, owner_id, starts_at, ends_at)
     VALUES ($1, $2, 'زمستان', $3, $4, $5) RETURNING id`,
    [tenant, unit, user, ...period],
  );
  const campaign = await one(
    `INSERT INTO mktg.campaign (tenant_id, business_unit_id, workspace_id, owner_id, name,
       starts_at, ends_at) VALUES ($1, $2, $3, $4, 'کمپین نوروز', $5, $6) RETURNING id`,
    [tenant, unit, workspace, user, ...period],
  );
  await pool.query(
    `INSERT INTO mktg.lead_form (tenant_id, business_unit_id, campaign_id, code, title, fields,
       consent_text, landing_draft_id, created_by)
     VALUES ($1, $2, $3, $4, 'فرم نوروز', '[{"name": "full_name", "required": true}]', 'موافقم.',
             $5, $6)`,
    [tenant, unit, campaign, code, await seedLanding(user), user],
  );
  await pool.query(
    `INSERT INTO mktg.lead_form (tenant_id, business_unit_id, campaign_id, code, title, fields,
       consent_text, created_by)
     VALUES ($1, $2, $3, $4, 'همایش فروش زمستان', '[{"name": "full_name", "required": true}]',
             'موافقم.', $5)`,
    [tenant, unit, campaign, second, user],
  );
}

async function seed(subject: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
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
     VALUES ('feature.marketing.seo', $1, 'prod', 'true', 1, 'active', $2)`,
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
    marketingRoutes({ pool, audit, webUrl: base, tenantId: tenant }),
  ]);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'seo' });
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

test('the public page carries its SEO facts and the audit reports its faults', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto(`${base}/f/${code}`);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${base}/f/${code}`);
  await expect(page.locator('link[rel="alternate"][hreflang="fa"]')).toHaveCount(1);
  const ld = JSON.parse(
    (await page.locator('script[type="application/ld+json"]').textContent()) ?? '{}',
  );
  expect(ld).toMatchObject({ '@type': 'WebPage', url: `${base}/f/${code}`, inLanguage: 'fa' });
  await signIn(page, `${base}/marketing/seo`, realm, manager);
  await hydrated(page);
  await expect(page.getByText('هنوز ممیزی نشده است.')).toBeVisible();
  await page.getByRole('button', { name: 'ممیزی دوباره' }).click();
  const item = page.getByRole('listitem').filter({ hasText: 'ثبت‌نام در جشنوارهٔ نوروزی فروشگاه' });
  await expect(item).toContainText('تصویر متن جایگزین ندارد', { timeout: 30_000 });
  await expect(item).toContainText('توضیح متا (نخستین بند)');
  await expect(item).toContainText('canonical با http');
  await expectNoAxeViolations(page);
  for (const title of ['ثبت‌نام در جشنوارهٔ نوروزی فروشگاه', 'همایش فروش زمستان']) {
    const card = page.getByRole('listitem').filter({ hasText: title });
    const form = card.getByRole('form', { name: `کلیدواژه‌های «${title}»` });
    await form.getByLabel('کلیدواژه‌ها (با ویرگول یا خط جدا کنید)').fill('جشنواره نوروز');
    await form.getByRole('button', { name: 'ذخیرهٔ کلیدواژه‌ها' }).click();
    await expect(card).toContainText('کلیدواژه‌ها: جشنواره نوروز', { timeout: 30_000 });
    await hydrated(page);
  }
  await expect(page.getByText(/هم‌پوشانی کلیدواژه/u).first()).toBeVisible();
  await expect(page.getByText(/هم‌پوشانی کلیدواژه/u)).toHaveCount(2);
  await expectNoAxeViolations(page);
  const sitemap = await page.request.get(`${base}/sitemap.xml`);
  expect(sitemap.headers()['content-type']).toContain('application/xml');
  const xml = await sitemap.text();
  expect(xml).toContain(`<loc>${base}/f/${code}</loc>`);
  expect(xml).toContain(`<loc>${base}/f/${second}</loc>`);
});
