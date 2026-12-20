// T-508 in a real browser against real Keycloak, the marketing API and a stand-in ad platform: the
// system admin sees an ad account without a connector, defines one (JSON definition, write-only
// API key, on), sees its health card and the names of the secrets set, and a test pull reports
// what it read without saving anything. A viewer gets the forbidden page. axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import AxeBuilder from '@axe-core/playwright';
import { marketingRoutes } from '@lavin/api';
import { CATALOG, kekFromBytes, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import { breakGlassSubject, signIn, startValkey, startWeb, stopWeb } from './support/web-stack.ts';

disableRyukOnWindows();
const SECRET = randomBytes(20).toString('hex');
const UNIT = '00000000-0000-4000-8000-0000000000b1';
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let platform: Server;
let platformUrl = '';
let web: ChildProcess;
let base: string;
let profileId = '';

test.describe.configure({ mode: 'serial' });

/** Answers every request with one row of yesterday for an ad set nobody linked. */
async function startPlatform() {
  platform = createServer((request, response) => {
    request.resume();
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' }).format(
      Date.now() - 86_400_000,
    );
    const rows = [{ ad_group_id: 'g-1', date: day, cost: 1000, impressions: 50, clicks: 2 }];
    response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ data: rows }));
  });
  await new Promise<void>((done) => platform.listen(0, '127.0.0.1', done));
  return `127.0.0.1:${(platform.address() as AddressInfo).port}`;
}

async function bindRole(tenant: string, role: string) {
  await pool.query('DELETE FROM auth.role_binding WHERE principal_id = $1', [profileId]);
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type)
     SELECT $1, 'user', $2, id, 'tenant' FROM auth.role WHERE tenant_id IS NULL AND key = $3`,
    [tenant, profileId, role],
  );
}

/** Tenant, unit, the break-glass user as system admin, the ads flag and one ad account. */
async function seed(tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    UNIT,
  ]);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local') RETURNING id`,
    [tenant, await breakGlassSubject(realm)],
  );
  profileId = rows[0]?.id ?? '';
  await bindRole(tenant, 'system_admin');
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.marketing.ads', $1, 'prod', 'true', 1, 'active', $2)`,
    [tenant, profileId],
  );
  await pool.query(
    `INSERT INTO mktg.ad_account (tenant_id, business_unit_id, platform, external_id, name,
       currency, utm_source, created_by) VALUES ($1, $2, 'yektanet', 'yk-9', 'یکتانت نمونه',
       'IRR', 'yektanet', $3)`,
    [tenant, UNIT, profileId],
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
  await syncDefinitions(pool, CATALOG);
  const host = await startPlatform();
  platformUrl = `http://${host}`;
  const kek = kekFromBytes(randomBytes(32));
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    marketingRoutes({ pool, audit, webUrl: base, connectors: { kek, internalHosts: [host] } }),
  ]);
  await seed(realm.secrets.tenantId);
  web = await startWeb({
    port,
    base,
    realm,
    cache: valkey,
    apiUrl: api.url,
    name: 'ad-connectors',
  });
});

test.afterAll(async () => {
  stopWeb(web);
  platform?.close();
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

async function expectNoAxeViolations(page: Page) {
  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

const definition = () =>
  JSON.stringify({
    request: {
      method: 'GET',
      url: `${platformUrl}/report?account={account}&from={from}&to={to}`,
      headers: { Authorization: 'Bearer {api_key}' },
    },
    items: 'data',
    fields: {
      ad_set_id: 'ad_group_id',
      day: 'date',
      spend: 'cost',
      impressions: 'impressions',
      clicks: 'clicks',
    },
  });

test('the system admin defines a connector, sees its health and tests it', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/ads`, realm);
  await expect(page.getByRole('heading', { name: 'اتصال پلتفرم‌های تبلیغاتی' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  const card = page.getByRole('listitem').filter({ hasText: 'یکتانت نمونه' });
  await expect(card.getByTestId('connector-health')).toContainText('تعریف نشده');
  const form = card.getByRole('form', { name: 'تعریف اتصال یکتانت نمونه' });
  // A fill before hydration is lost: retry until the save lands.
  await expect(async () => {
    await form.getByLabel('تعریف درخواست و پاسخ (JSON)').fill(definition());
    await form.getByLabel('کلید API').fill(SECRET);
    await form.getByLabel('اتصال روشن باشد (هر ۶ ساعت خوانده می‌شود)').check();
    await form.getByRole('button', { name: 'ذخیرهٔ اتصال' }).click();
    // After the save the refresh adds the test button and its own status line before the form's:
    // match by text, or `.first()` may watch the empty one for the whole retry.
    await expect(form.getByRole('status').filter({ hasText: 'اتصال ذخیره شد.' })).toBeVisible({
      timeout: 5_000,
    });
  }).toPass({ timeout: 120_000 });
  await expect(form.getByLabel('کلید API')).toHaveValue('');
  await expect(card.getByTestId('connector-health')).toContainText('هنوز خوانده نشده');
  await expect(card.getByTestId('connector-health')).toContainText('api_key');
  await form.getByRole('button', { name: 'آزمون اتصال' }).click();
  await expect(form).toContainText('چیزی ذخیره نشد', { timeout: 30_000 });
  await expect(form).toContainText('ردیف با مجموعهٔ تبلیغ ناشناخته');
  expect(await page.content()).not.toContain(SECRET);
  const saved = await pool.query('SELECT count(*)::int AS n FROM mktg.ad_metric');
  expect(saved.rows[0]?.n).toBe(0);
  await expectNoAxeViolations(page);
});

test('without admin.integrations.manage the page is forbidden', async ({ page }) => {
  await bindRole(realm.secrets.tenantId, 'viewer');
  await signIn(page, `${base}/admin/ads`, realm);
  // In `main`: Next's route announcer is an alert too, there once the page has hydrated (T-575).
  await expect(page.getByRole('main').getByRole('alert')).toHaveText('به این بخش دسترسی ندارید.');
  await expectNoAxeViolations(page);
});
