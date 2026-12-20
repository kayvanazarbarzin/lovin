// T-509 in a real browser against real Keycloak, the sales API and a stand-in ERP: the system
// admin defines the read-only connector (JSON customers and products, SOAP/XML invoices, a
// write-only API key, on, every 30 minutes), a test read reports first-page counts without saving
// anything, and after a sync the health card shows the records read. A viewer gets the forbidden
// page. axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import AxeBuilder from '@axe-core/playwright';
import { erpRoutes, syncErpConnectors } from '@lavin/api';
import { CATALOG, kekFromBytes, syncDefinitions, type Kek } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import { breakGlassSubject, signIn, startValkey, startWeb, stopWeb } from './support/web-stack.ts';

disableRyukOnWindows();
const SECRET = randomBytes(20).toString('hex');
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let erp: Server;
let erpHost = '';
let kek: Kek;
let web: ChildProcess;
let base: string;
let profileId = '';

test.describe.configure({ mode: 'serial' });

const INVOICES = `<Envelope><Body><GetInvoicesResult>
  <Invoice><ID>i-1</ID><Number>1403-17</Number><State>Paid</State></Invoice>
</GetInvoicesResult></Body></Envelope>`;

/** Answers only requests that carry the API key: two customers, one product, one invoice. */
async function startErp() {
  erp = createServer((request, response) => {
    request.resume();
    if (request.headers.authorization !== `Bearer ${SECRET}`)
      return void response.writeHead(401).end();
    if (request.url?.startsWith('/invoices'))
      return void response.writeHead(200, { 'content-type': 'text/xml' }).end(INVOICES);
    const items = request.url?.startsWith('/customers')
      ? [
          { ID: 'c-1', Name: 'شرکت نمونه' },
          { ID: 'c-2', Name: 'فروشگاه آزمون' },
        ]
      : [{ ID: 'p-1', Title: 'کالای نمونه', Price: 1200000 }];
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ items }));
  });
  await new Promise<void>((done) => erp.listen(0, '127.0.0.1', done));
  return `127.0.0.1:${(erp.address() as AddressInfo).port}`;
}

async function bindRole(tenant: string, role: string) {
  await pool.query('DELETE FROM auth.role_binding WHERE principal_id = $1', [profileId]);
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type)
     SELECT $1, 'user', $2, id, 'tenant' FROM auth.role WHERE tenant_id IS NULL AND key = $3`,
    [tenant, profileId, role],
  );
}

/** Tenant, the break-glass user as system admin and the ERP flag on. */
async function seed(tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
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
     VALUES ('feature.sales.erp', $1, 'prod', 'true', 1, 'active', $2)`,
    [tenant, profileId],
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
  erpHost = await startErp();
  kek = kekFromBytes(randomBytes(32));
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    erpRoutes({ pool, audit, kek, internalHosts: [erpHost] }),
  ]);
  await seed(realm.secrets.tenantId);
  web = await startWeb({
    port,
    base,
    realm,
    cache: valkey,
    apiUrl: api.url,
    name: 'erp-connector',
  });
});

test.afterAll(async () => {
  stopWeb(web);
  erp?.close();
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

const definition = () => {
  const origin = `http://${erpHost}`;
  return JSON.stringify({
    auth: { mode: 'header', header: { name: 'Authorization', value: 'Bearer {api_key}' } },
    customer: {
      request: { method: 'GET', url: `${origin}/customers?page={page}` },
      items: 'items',
      paging: { size: 100 },
      fields: { id: 'ID', name: 'Name' },
    },
    product: {
      request: { method: 'GET', url: `${origin}/products` },
      items: 'items',
      fields: { id: 'ID', name: 'Title', price: 'Price' },
    },
    invoice: {
      request: {
        method: 'POST',
        url: `${origin}/invoices`,
        body: { format: 'xml', text: '<Envelope><Body><GetInvoices/></Body></Envelope>' },
      },
      answer: 'xml',
      items: 'Envelope.Body.GetInvoicesResult.Invoice',
      fields: { id: 'ID', number: 'Number', status: 'State' },
    },
  });
};

test('the system admin defines the connector, tests it and sees its health', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/admin/erp`, realm);
  await expect(page.getByRole('heading', { name: 'اتصال به ERP (راهکاران)' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  const health = page.getByTestId('erp-health');
  await expect(health).toContainText('تعریف نشده');
  const form = page.getByRole('form', { name: 'تعریف اتصال ERP' });
  // A fill before hydration is lost: retry until the save lands.
  await expect(async () => {
    await form.getByLabel('تعریف درخواست‌ها و پاسخ‌ها (JSON)').fill(definition());
    await form.getByLabel('کلید API').fill(SECRET);
    await form.getByLabel('فاصلهٔ خواندن (دقیقه)').fill('30');
    await form.getByLabel('اتصال روشن').check();
    await form.getByRole('button', { name: 'ذخیرهٔ اتصال' }).click();
    // After the save the refresh adds the test button and its own status line: match by text.
    await expect(form.getByRole('status').filter({ hasText: 'اتصال ذخیره شد.' })).toBeVisible({
      timeout: 5_000,
    });
  }).toPass({ timeout: 120_000 });
  await expect(form.getByLabel('کلید API')).toHaveValue('');
  await expect(health).toContainText('هنوز خوانده نشده');
  await expect(health).toContainText('خواندن هر ۳۰ دقیقه');
  await expect(health).toContainText('api_key');
  await form.getByRole('button', { name: 'آزمایش اتصال' }).click();
  await expect(form).toContainText('۲ مشتری، ۱ کالا، ۱ فاکتور. چیزی ذخیره نشد.', {
    timeout: 30_000,
  });
  const saved = await pool.query('SELECT count(*)::int AS n FROM sale.erp_record');
  expect(saved.rows[0]?.n).toBe(0);
  await syncErpConnectors({ pool, kek, internalHosts: [erpHost] });
  await page.reload();
  await expect(health).toContainText('سالم');
  await expect(health).toContainText('رکوردها: ۲ مشتری، ۱ کالا، ۱ فاکتور');
  expect(await page.content()).not.toContain(SECRET);
  await expectNoAxeViolations(page);
});

test('without admin.integrations.manage the page is forbidden', async ({ page }) => {
  await bindRole(realm.secrets.tenantId, 'viewer');
  await signIn(page, `${base}/admin/erp`, realm);
  // In `main`: Next's route announcer is an alert too, there once the page has hydrated (T-575).
  await expect(page.getByRole('main').getByRole('alert')).toHaveText('به این بخش دسترسی ندارید.');
  await expectNoAxeViolations(page);
});
