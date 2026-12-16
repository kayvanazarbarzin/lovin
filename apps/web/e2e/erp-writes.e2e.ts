// T-553 in a real browser against real Keycloak, real Corteza, the sales API and a stand-in ERP: a
// sales agent asks to send their won deal with product lines to the ERP and sees it wait for an
// approval (they have no link to the approvals); a sales manager of the team sees the request with
// its lines and totals in Persian digits and approves it; the worker's send creates the customer
// and the proforma once, and the deal then shows the proforma number. axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { dealLineRoutes, erpWriteRoutes, sendErpWrites } from '@lavin/api';
import { loadAccess } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import {
  CATALOG,
  erpHttpSchema,
  kekFromBytes,
  PIPELINES_KEY,
  storeSecret,
  syncDefinitions,
} from '@lavin/settings';
import { disableRyukOnWindows, freePort, startSmsPanel } from '@lavin/test-kit';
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
let backend: Awaited<ReturnType<typeof startCrmApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let erp: Awaited<ReturnType<typeof startSmsPanel>>;
let web: ChildProcess;
let base: string;
let org: Organization;
const kek = kekFromBytes(randomBytes(32));
const agent: RealmUser = { username: 'agent1', password: randomBytes(12).toString('hex') };
const manager: RealmUser = { username: 'manager1', password: randomBytes(12).toString('hex') };
let deal = '';

test.describe.configure({ mode: 'serial' });

const PIPELINE = {
  key: 'b2b',
  name: 'فروش سازمانی',
  stages: [
    { id: 'new', name: 'جدید', probability: 10 },
    { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
  ],
  transitions: { new: ['won'] },
};

/** Customer and proforma requests to the stand-in ERP; the proforma's lines as a JSON list. */
const definition = () =>
  erpHttpSchema.parse({
    auth: { mode: 'header', header: { name: 'Authorization', value: 'Bearer {api_key}' } },
    product: {
      request: { method: 'GET', url: `${erp.url}/products` },
      items: '',
      fields: { id: 'Id', name: 'Name' },
    },
    write: {
      customer: {
        request: {
          method: 'POST',
          url: `${erp.url}/persons`,
          body: { format: 'json', fields: { Name: '{name}', Mobile: '{phone}' } },
        },
        id: 'Result.Id',
      },
      proforma: {
        request: {
          method: 'POST',
          url: `${erp.url}/proformas`,
          body: { format: 'json', fields: { Customer: '{customer_id}', Items: '{lines}' } },
        },
        id: 'Result.Id',
        number: 'Result.Number',
        line: { format: 'json', fields: { Product: '{product_id}', Qty: '{quantity:number}' } },
      },
    },
    secrets: { api_key: 'stand-in-key' },
  });

async function setting(key: string, value: unknown, actorId: string) {
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
       activated_at) VALUES ($1, $2, 'prod', $3, 1, 'active', $4, now())`,
    [key, org.tenant, JSON.stringify(value), actorId],
  );
}

/** Two of «کالای یک» at 1,200,000 with 10% off: 2,160,000 net, 9% VAT. */
async function seedLines(dealId: string) {
  await pool.query(
    `INSERT INTO sale.deal_line_set (tenant_id, deal_id, version, currency, net_total)
     VALUES ($1, $2, 1, 'IRR', 2160000)`,
    [org.tenant, dealId],
  );
  await pool.query(
    `INSERT INTO sale.deal_line (tenant_id, deal_id, line_no, product_id, name, code, unit,
       quantity, unit_price, discount_percent)
     VALUES ($1, $2, 1, 'p-1', 'کالای یک', 'K1', 'عدد', 2, 1200000, 10)`,
    [org.tenant, dealId],
  );
}

/** The flags, the VAT, the pipeline, the ERP definition and the agent's won deal with a contact. */
async function seed(subject: string, agentId: string) {
  await syncDefinitions(pool, CATALOG);
  await setting('feature.sales.erp', true, agentId);
  await setting('feature.sales.erp_write', true, agentId);
  await setting('sales.vat', { percent: 9 }, agentId);
  await setting(PIPELINES_KEY, { pipelines: [PIPELINE] }, agentId);
  const secret = { tenantId: org.tenant, name: 'sale.erp_connector' };
  await storeSecret(pool, kek, secret, JSON.stringify(definition()));
  const access = await loadAccess(pool, {
    kind: 'user',
    groups: [],
    subject,
    tenantId: org.tenant,
  });
  const owner = { teamId: org.teamA, businessUnitId: org.unit, ownerUserId: agentId };
  const crm = backend.repository.crm;
  const contact = await crm.create(
    access,
    'contact',
    { title: 'علی رضایی', phone: '09125550000' },
    owner,
  );
  if (!contact) throw new Error('contact not created');
  const fields = {
    title: 'تجهیز دفتر',
    pipeline_key: 'b2b',
    pipeline_version: 1,
    stage: 'won',
    contact_id: recordAggregateId(org.tenant, 'contact', contact.id),
  };
  const record = await crm.create(access, 'deal', fields, owner);
  if (!record) throw new Error('deal not created');
  deal = recordAggregateId(org.tenant, 'deal', record.id);
  await seedLines(deal);
}

test.beforeAll(async () => {
  test.setTimeout(900_000);
  const port = await freePort();
  base = `http://localhost:${port}`;
  [realm, valkey, database, erp] = await Promise.all([
    startRealmStack({ LAVIN_WEB_URL: base }),
    startValkey(),
    startDatabase(),
    startSmsPanel(),
  ]);
  pool = new pg.Pool({ ...database.app, max: 6 });
  backend = await startCrmApi(pool, realm.keycloakUrl, (deps) => [
    dealLineRoutes(deps),
    erpWriteRoutes(deps),
  ]);
  org = await seedOrganization(pool, realm.secrets.tenantId);
  const agentSubject = await createRealmUser(realm, agent);
  const agentId = await addPerson(pool, org, {
    subject: agentSubject,
    username: agent.username,
    role: 'sales_agent',
    team: org.teamA,
  });
  await addPerson(pool, org, {
    subject: await createRealmUser(realm, manager),
    username: manager.username,
    role: 'sales_manager',
    team: org.teamA,
  });
  await seed(agentSubject, agentId);
  const name = 'erp-writes';
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: backend.api.url, name });
});

test.afterAll(async () => {
  stopWeb(web);
  await erp?.close();
  await backend?.api.app.close();
  await pool?.end();
  await Promise.all([
    database?.container.stop(),
    backend?.corteza.stop(),
    realm?.stop(),
    valkey?.container.stop(),
  ]);
});

const hydrated = (page: Page) => page.waitForLoadState('networkidle');

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

const approvalsLink = (page: Page) =>
  page.getByRole('link', { name: 'تأیید ارسال به ERP', exact: true });

test('an agent asks to send a won deal to the ERP and it waits for approval', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/deals/${deal}`, realm, agent);
  await hydrated(page);
  const section = page.getByRole('region', { name: 'ارسال به ERP' });
  await expect(section.getByText('هنوز درخواستی برای ارسال این معامله به ERP')).toBeVisible();
  await section.getByRole('button', { name: 'ارسال به ERP', exact: true }).click();
  await expect(section.getByRole('status')).toHaveText(
    'درخواست ارسال ثبت شد و منتظر تأیید مدیر فروش است.',
  );
  await expect(section.getByTestId('erp-write')).toContainText('در انتظار تأیید');
  await expect(section.getByRole('button')).toHaveCount(0);
  await expect(approvalsLink(page)).toHaveCount(0);
  await expectNoAxeViolations(page);
});

test('a sales manager approves it and the worker sends it to the ERP once', async ({ page }) => {
  test.setTimeout(300_000);
  erp.on('POST /persons', { json: { Result: { Id: 'c-9' } } });
  erp.on('POST /proformas', { json: { Result: { Id: 'pf-1', Number: '1403-0012' } } });
  await signIn(page, `${base}/sales/erp-writes`, realm, manager);
  await hydrated(page);
  await expect(approvalsLink(page)).toBeVisible();
  const request = page.getByRole('article', { name: 'تجهیز دفتر' });
  await expect(request).toContainText('مخاطب: علی رضایی');
  await expect(request.getByRole('cell', { name: '۲٬۱۶۰٬۰۰۰' })).toBeVisible();
  const totals = request.getByTestId('erp-write-totals');
  await expect(totals).toContainText('مالیات بر ارزش افزوده (۹ درصد)');
  await expect(totals).toContainText('۱۹۴٬۴۰۰');
  await expect(totals).toContainText('۲٬۳۵۴٬۴۰۰');
  await expectNoAxeViolations(page);
  await request.getByRole('button', { name: 'تأیید و ارسال', exact: true }).click();
  await expect(page.getByText('درخواستی در این وضعیت نیست.')).toBeVisible();
  erp.requests.length = 0;
  expect(await sendErpWrites({ pool, kek, internalHosts: [erp.host] })).toBe(1);
  expect(await sendErpWrites({ pool, kek, internalHosts: [erp.host] })).toBe(0);
  expect(erp.requests.map((entry) => entry.path)).toEqual(['/persons', '/proformas']);
  expect(JSON.parse(erp.requests[1]?.body ?? '{}')).toEqual({
    Customer: 'c-9',
    Items: [{ Product: 'p-1', Qty: 2 }],
  });
  await page.getByRole('link', { name: 'ارسال‌شده', exact: true }).click();
  await expect(request).toContainText('شمارهٔ پیش‌فاکتور در ERP: 1403-0012');
});

test('the deal shows the proforma number once sent', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/deals/${deal}`, realm, agent);
  await hydrated(page);
  const section = page.getByRole('region', { name: 'ارسال به ERP' });
  const sent = section.getByTestId('erp-write');
  await expect(sent).toContainText('ارسال‌شده');
  await expect(sent).toContainText('شمارهٔ پیش‌فاکتور در ERP: 1403-0012');
  await expect(sent).toContainText('مشتری تازه در ERP ساخته شد');
  await expect(section.getByRole('button')).toHaveCount(0);
  await expectNoAxeViolations(page);
});
