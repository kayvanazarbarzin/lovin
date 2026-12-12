// T-511 in a real browser against real Keycloak and the marketing API, with
// `feature.marketing.experiments` on: a marketing manager creates an A/B experiment on a website
// touchpoint's text and starts it; 40 visitors come through the public variant route and those
// shown the challenger click the short link; once both arms reach the sample of 10 the page shows
// the winner with its confidence interval. An analyst (no `marketing.campaign.edit`) gets 403 on
// start. axe finds nothing on the page.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { marketingRoutes } from '@lavin/api';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { browserLogin } from '../../../tools/keycloak-realm/src/browser-login.ts';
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
let campaign: string;
const unit = randomUUID();
const code = 'AbTest12';
const manager: RealmUser = { username: 'ab1', password: randomBytes(12).toString('hex') };
const analyst: RealmUser = { username: 'ab2', password: randomBytes(12).toString('hex') };

test.describe.configure({ mode: 'serial' });

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function person(subject: string, user: RealmUser, role: string) {
  const id = await one(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source,
       business_unit_id) VALUES ($1, $2, $3, $3, 'local', $4) RETURNING id`,
    [tenant, subject, user.username, unit],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'business_unit', $3 FROM auth.role
      WHERE tenant_id IS NULL AND key = $4`,
    [tenant, id, unit, role],
  );
  return id;
}

/** Campaign «کمپین آزمایش» with a website touchpoint and its short link. */
async function seedCampaign(user: string) {
  const period = ['2026-12-01T00:00:00Z', '2027-06-01T00:00:00Z'];
  const workspace = await one(
    `INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, owner_id, starts_at, ends_at)
     VALUES ($1, $2, 'زمستان', $3, $4, $5) RETURNING id`,
    [tenant, unit, user, ...period],
  );
  campaign = await one(
    `INSERT INTO mktg.campaign (tenant_id, business_unit_id, workspace_id, owner_id, name,
       starts_at, ends_at) VALUES ($1, $2, $3, $4, 'کمپین آزمایش', $5, $6) RETURNING id`,
    [tenant, unit, workspace, user, ...period],
  );
  const touchpoint = await one(
    `INSERT INTO mktg.touchpoint (tenant_id, business_unit_id, campaign_id, channel, utm)
     VALUES ($1, $2, $3, 'website', '{"source": "site"}') RETURNING id`,
    [tenant, unit, campaign],
  );
  await pool.query(
    `INSERT INTO mktg.short_link (tenant_id, business_unit_id, campaign_id, touchpoint_id, code,
       target_url, created_by) VALUES ($1, $2, $3, $4, $5, 'https://example.ir/offer', $6)`,
    [tenant, unit, campaign, touchpoint, code, user],
  );
}

async function seed(managerSubject: string, analystSubject: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  const user = await person(managerSubject, manager, 'marketing_manager');
  await person(analystSubject, analyst, 'analyst');
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.marketing.experiments', $1, 'prod', 'true', 1, 'active', $2)`,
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
  await seed(await createRealmUser(realm, manager), await createRealmUser(realm, analyst));
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    marketingRoutes({ pool, audit, webUrl: base }),
  ]);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'experiments' });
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

/** 40 visitors see a variant; those shown the challenger click the short link. */
async function sendTraffic(id: string) {
  for (let n = 0; n < 40; n += 1) {
    const visitor = `e2e-visitor-${n}`;
    const response = await fetch(
      `${api.url}/api/v1/public/marketing/experiments/${id}/variant?visitor=${visitor}`,
    );
    const { variant } = (await response.json()) as { variant: string };
    if (variant !== 'b') continue;
    const click = await fetch(
      `${api.url}/api/v1/public/marketing/links/${code}?visitor=${visitor}`,
      {
        redirect: 'manual',
      },
    );
    expect(click.status).toBe(302);
  }
}

async function createExperiment(page: Page) {
  const form = page.getByRole('form', { name: 'آزمایش A/B تازه' });
  await form.getByLabel('touchpoint یا فرم').selectOption({ label: 'وب‌سایت' });
  await form.getByLabel('نام آزمایش').fill('متن بنر');
  await form.getByLabel('متن پایه').fill('تخفیف زمستانه');
  await form.getByLabel('متن رقیب').fill('همین امروز ۳۰٪ تخفیف بگیرید');
  await form.getByLabel('کمینهٔ نمایش هر گروه').fill('10');
  await form.getByLabel('حداکثر مدت (روز)').fill('7');
  await form.getByRole('button', { name: 'ساخت آزمایش' }).click();
  await expect(page.getByText('پیش‌نویس', { exact: true })).toBeVisible({ timeout: 30_000 });
}

test('a marketer runs an A/B experiment to a winner', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/marketing/campaigns/${campaign}`, realm, manager);
  await hydrated(page);
  await expect(page.getByRole('heading', { name: 'آزمایش‌های A/B' })).toBeVisible();
  await createExperiment(page);
  await expectNoAxeViolations(page);
  await page.getByRole('button', { name: 'شروع آزمایش' }).click();
  await expect(page.getByText(/هنوز معنادار نیست/u)).toBeVisible({ timeout: 30_000 });
  const id = await one('SELECT id FROM mktg.experiment WHERE campaign_id = $1', [campaign]);
  await sendTraffic(id);
  await page.reload();
  await hydrated(page);
  await expect(page.getByText('برنده: «همین امروز ۳۰٪ تخفیف بگیرید»')).toBeVisible();
  await expect(page.getByText(/بازهٔ اطمینان/u)).toBeVisible();
  await expectNoAxeViolations(page);
  const login = await browserLogin(
    {
      issuer: `${realm.keycloakUrl}/realms/lavin`,
      clientId: 'lavin-web',
      clientSecret: realm.secrets.webClientSecret,
      redirectUri: `${base}/auth/callback`,
    },
    analyst,
  );
  if (login.kind !== 'tokens') throw new Error(`analyst login: ${login.kind}`);
  const start = await fetch(`${api.url}/api/v1/experiments/${id}/start`, {
    method: 'POST',
    headers: { authorization: `Bearer ${login.accessToken}` },
  });
  expect(start.status).toBe(403);
});
