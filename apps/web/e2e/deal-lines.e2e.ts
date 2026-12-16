// T-554 in a real browser against real Keycloak, real Corteza and the sales API: a sales agent
// adds synced ERP products to their deal (a product without a price cannot be added), types
// quantities and a discount in Persian digits, is told which row is wrong, and saves; the lines,
// the net total, the organisation's VAT and the total with tax show in Persian digits. Once the
// worker's consumer copies the net total to the deal, the amount field is read-only. A viewer sees
// the lines without any edit control. axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { dealAmountConsumer, dealLineRoutes } from '@lavin/api';
import { loadAccess } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import type { EventEnvelope } from '@lavin/events';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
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
let web: ChildProcess;
let base: string;
let org: Organization;
const agent: RealmUser = { username: 'agent1', password: randomBytes(12).toString('hex') };
const viewer: RealmUser = { username: 'viewer1', password: randomBytes(12).toString('hex') };
let deal = '';

test.describe.configure({ mode: 'serial' });

const PRODUCTS = [
  { id: 'p-1', name: 'کالای یک', code: 'K1', unit: 'عدد', price: '1,200,000', currency: 'IRR' },
  { id: 'p-2', name: 'خدمت دو', price: '250000', currency: 'IRR' },
  { id: 'p-3', name: 'بی‌قیمت', currency: 'IRR' },
];

/** The ERP flag on, a 9% VAT, three synced products and the agent's deal. */
async function seed(subject: string, agentId: string) {
  await syncDefinitions(pool, CATALOG);
  for (const [key, value] of [
    ['feature.sales.erp', 'true'],
    ['sales.vat', JSON.stringify({ percent: 9 })],
  ])
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id,
         activated_at) VALUES ($1, $2, 'prod', $3, 1, 'active', $4, now())`,
      [key, org.tenant, value, agentId],
    );
  for (const product of PRODUCTS)
    await pool.query(
      `INSERT INTO sale.erp_record (tenant_id, entity, external_id, fields, synced_at)
       VALUES ($1, 'product', $2, $3, now())`,
      [org.tenant, product.id, JSON.stringify(product)],
    );
  const access = await loadAccess(pool, {
    kind: 'user',
    groups: [],
    subject,
    tenantId: org.tenant,
  });
  const record = await backend.repository.crm.create(
    access,
    'deal',
    { title: 'تجهیز دفتر' },
    { teamId: org.teamA, businessUnitId: org.unit, ownerUserId: agentId },
  );
  if (!record) throw new Error('deal not created');
  deal = recordAggregateId(org.tenant, 'deal', record.id);
}

/** What the worker does with the latest lines event: the deal's amount becomes the net total. */
async function deliverLines() {
  const { rows } = await pool.query<EventEnvelope>(
    `SELECT id AS event_id, event_type, schema_version, tenant_id, aggregate_type, aggregate_id,
            aggregate_version::int, occurred_at, correlation_id, causation_id, actor, payload
       FROM evnt.outbox WHERE event_type = 'sale.deal_lines.changed.v1'
      ORDER BY occurred_at DESC, id DESC LIMIT 1`,
  );
  const event = rows[0];
  if (!event) throw new Error('no lines event in the outbox');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await dealAmountConsumer(org.tenant, backend.repository.crm).handler(event, client);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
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
  backend = await startCrmApi(pool, realm.keycloakUrl, (deps) => [dealLineRoutes(deps)]);
  org = await seedOrganization(pool, realm.secrets.tenantId);
  const agentSubject = await createRealmUser(realm, agent);
  const agentId = await addPerson(pool, org, {
    subject: agentSubject,
    username: agent.username,
    role: 'sales_agent',
    team: org.teamA,
  });
  await addPerson(pool, org, {
    subject: await createRealmUser(realm, viewer),
    username: viewer.username,
    role: 'viewer',
    team: org.teamA,
  });
  await seed(agentSubject, agentId);
  const name = 'deal-lines';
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

const hydrated = (page: Page) => page.waitForLoadState('networkidle');

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

async function addProducts(page: Page) {
  const section = page.getByRole('region', { name: 'ردیف‌های کالا' });
  await expect(section.getByText('هنوز کالایی به این معامله افزوده نشده است.')).toBeVisible();
  await section.getByLabel('جستجوی کالا در ERP', { exact: true }).fill('كالا');
  await section.getByRole('button', { name: 'جستجو', exact: true }).click();
  await section.getByRole('button', { name: 'افزودن کالای یک', exact: true }).click();
  await section.getByLabel('جستجوی کالا در ERP', { exact: true }).fill('');
  await section.getByRole('button', { name: 'جستجو', exact: true }).click();
  await expect(section.getByRole('button', { name: 'افزودن بی‌قیمت', exact: true })).toBeDisabled();
  await expect(
    section.getByRole('button', { name: 'افزودن کالای یک', exact: true }),
  ).toBeDisabled();
  await section.getByRole('button', { name: 'افزودن خدمت دو', exact: true }).click();
  return section;
}

test('an agent adds priced ERP products and sees the totals with VAT in Persian digits', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/deals/${deal}`, realm, agent);
  await hydrated(page);
  const section = await addProducts(page);
  await section.getByLabel('مقدار کالای یک', { exact: true }).fill('۰');
  await section.getByRole('button', { name: 'ذخیرهٔ ردیف‌ها', exact: true }).click();
  await expect(section.getByRole('alert')).toHaveText(
    'ردیف ۱: مقدار باید بزرگ‌تر از صفر و حداکثر با سه رقم اعشار باشد.',
  );
  await section.getByLabel('مقدار کالای یک', { exact: true }).fill('۲');
  await section.getByLabel('درصد تخفیف کالای یک', { exact: true }).fill('۱۰');
  await section.getByLabel('مقدار خدمت دو', { exact: true }).fill('۱٫۵');
  await section.getByRole('button', { name: 'ذخیرهٔ ردیف‌ها', exact: true }).click();
  await expect(section.getByRole('status')).toHaveText(
    'ردیف‌ها ذخیره شد؛ مبلغ معامله به‌زودی به‌روز می‌شود.',
  );
  await expect(section.getByTestId('deal-line-net')).toHaveText(['۲٬۱۶۰٬۰۰۰', '۳۷۵٬۰۰۰']);
  const totals = section.getByTestId('deal-line-totals');
  await expect(totals).toContainText('۲٬۵۳۵٬۰۰۰');
  await expect(totals).toContainText('مالیات بر ارزش افزوده (۹ درصد)');
  await expect(totals).toContainText('۲۲۸٬۱۵۰');
  await expect(totals).toContainText('۲٬۷۶۳٬۱۵۰');
  await expectNoAxeViolations(page);
});

test('the deal amount follows the lines and is read-only on the edit form', async ({ page }) => {
  test.setTimeout(300_000);
  await deliverLines();
  await signIn(page, `${base}/crm/deals/${deal}`, realm, agent);
  await hydrated(page);
  await expect(page.locator('dl').first()).toContainText('۲٬۵۳۵٬۰۰۰');
  const amount = page.getByLabel('مبلغ', { exact: true });
  await expect(amount).toHaveAttribute('readonly', '');
  await expect(
    page.getByText('این معامله ردیف کالا دارد؛ مبلغ برابر جمع خالص ردیف‌هاست', { exact: false }),
  ).toBeVisible();
  await expectNoAxeViolations(page);
});

test('a viewer sees the lines and totals without edit controls', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/deals/${deal}`, realm, viewer);
  await hydrated(page);
  const section = page.getByRole('region', { name: 'ردیف‌های کالا' });
  await expect(section.getByText('کالای یک', { exact: true })).toBeVisible();
  await expect(section.getByTestId('deal-line-totals')).toContainText('۲٬۷۶۳٬۱۵۰');
  await expect(section.getByRole('textbox')).toHaveCount(0);
  await expect(section.getByRole('button')).toHaveCount(0);
  await expect(page.getByLabel('مبلغ', { exact: true })).toHaveCount(0);
  await expectNoAxeViolations(page);
});
