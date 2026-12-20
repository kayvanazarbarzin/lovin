// T-576 in a real browser against real Keycloak and real Corteza: a sales manager enters a lead
// with a company, opens «تبدیل به فرصت فروش» and converts it with the default new contact. The
// deal opens with that contact (made from the lead's name, phone and e-mail), the deal names the
// lead, the lead shows as converted and offers no second conversion. A marketing manager, who may
// view the lead but not create deals, sees no conversion link and is refused on the page. axe
// finds nothing on the lead, conversion and deal pages.
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { loadAccess } from '@lavin/authz';
import { recordIdOf } from '@lavin/crm-adapter';
import {
  activateVersion,
  CATALOG,
  insertVersion,
  PIPELINES_KEY,
  settingRef,
  syncDefinitions,
  type Pipeline,
} from '@lavin/settings';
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
  untilHydrated,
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
let managerId: string;
let managerSubject: string;
const manager: RealmUser = { username: 'manager1', password: randomBytes(12).toString('hex') };
const marketer: RealmUser = { username: 'marketer1', password: randomBytes(12).toString('hex') };
const made = { lead: '' };
const UUID_PATH = '[0-9a-f-]{36}';

const pipeline: Pipeline = {
  key: 'b2b',
  name: 'فروش سازمانی',
  stages: [
    { id: 'new', name: 'جدید', probability: 10 },
    { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
    { id: 'lost', name: 'ناموفق', probability: 0, outcome: 'lost' },
  ],
  transitions: { new: ['won', 'lost'] },
};

test.describe.configure({ mode: 'serial' });

async function publishPipeline() {
  const definition = CATALOG.find((item) => item.key === PIPELINES_KEY);
  if (!definition) throw new Error('pipeline setting missing');
  await syncDefinitions(pool, CATALOG);
  const ref = settingRef(definition, org.tenant, 'prod');
  const client = await pool.connect();
  try {
    const value = { pipelines: [pipeline] };
    const version = await insertVersion(client, ref, {
      value,
      actorId: managerId,
      status: 'draft',
    });
    await activateVersion(client, ref, version.id, { from: 'draft', replaced: 'superseded' });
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
  pool = new pg.Pool({ ...database.app, max: 4 });
  backend = await startCrmApi(pool, realm.keycloakUrl);
  org = await seedOrganization(pool, realm.secrets.tenantId);
  managerSubject = await createRealmUser(realm, manager);
  managerId = await addPerson(pool, org, {
    subject: managerSubject,
    username: manager.username,
    role: 'sales_manager',
    team: org.teamA,
  });
  await addPerson(pool, org, {
    subject: await createRealmUser(realm, marketer),
    username: marketer.username,
    role: 'marketing_manager',
    team: org.teamA,
  });
  await publishPipeline();
  const name = 'lead-convert';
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
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

async function enterLead(page: Page) {
  await page.goto(`${base}/crm/leads/new`);
  const create = page.getByRole('button', { name: 'ایجاد', exact: true });
  await untilHydrated(create);
  await page.getByLabel('نام و نام خانوادگی', { exact: true }).fill('سارا احمدی');
  await page.getByLabel('تلفن', { exact: true }).fill('09121234567');
  await page.getByLabel('ایمیل', { exact: true }).fill('sara@example.ir');
  await page.getByLabel('شرکت', { exact: true }).fill('پارس داده');
  await create.click();
  await page.waitForURL(new RegExp(`/crm/leads/${UUID_PATH}$`, 'u'), { timeout: 60_000 });
  return new URL(page.url()).pathname.split('/').at(-1) ?? '';
}

/** The `lead_id` the new deal carries in Corteza. */
async function leadOfDeal(dealId: string) {
  const access = await loadAccess(pool, {
    kind: 'user',
    groups: [],
    subject: managerSubject,
    tenantId: org.tenant,
  });
  const recordId = recordIdOf(org.tenant, 'deal', dealId);
  if (!recordId) throw new Error('deal id is not a deal');
  const record = await backend.repository.crm.get(access, 'deal', recordId);
  return record?.fields['lead_id'];
}

test('a sales manager converts a lead into a deal with a contact made from the lead', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/leads`, realm, manager);
  made.lead = await enterLead(page);
  await expectNoAxeViolations(page);
  await page.getByRole('link', { name: 'تبدیل به فرصت فروش' }).click();
  await page.waitForURL(`${base}/crm/leads/${made.lead}/convert`, { timeout: 60_000 });
  const convert = page.getByRole('button', { name: 'تبدیل', exact: true });
  await untilHydrated(convert);
  await expect(page.getByRole('heading', { name: 'تبدیل سرنخ به فرصت فروش' })).toBeVisible();
  await expect(page.getByLabel('عنوان', { exact: true })).toHaveValue('پارس داده');
  const contact = page.getByLabel('مخاطب', { exact: true });
  await expect(contact.locator('option:checked')).toHaveText('مخاطب جدید از سرنخ: سارا احمدی');
  await expectNoAxeViolations(page);
  await page.getByLabel('مبلغ', { exact: true }).fill('۲۵۰٬۰۰۰');
  await convert.click();
  await page.waitForURL(new RegExp(`/crm/deals/${UUID_PATH}$`, 'u'), { timeout: 60_000 });
  const dealId = new URL(page.url()).pathname.split('/').at(-1) ?? '';
  await expect(page.getByRole('heading', { name: 'پارس داده' })).toBeVisible();
  const contactLink = page.getByRole('link', { name: 'سارا احمدی' });
  await expect(contactLink).toBeVisible();
  await expectNoAxeViolations(page);
  expect(await leadOfDeal(dealId)).toBe(made.lead);
  await contactLink.click();
  await page.waitForURL(new RegExp(`/crm/contacts/${UUID_PATH}$`, 'u'), { timeout: 60_000 });
  await expect(page.locator('main')).toContainText('sara@example.ir');
  await expect(page.locator('main')).toContainText('9121234567');
});

test('a converted lead shows its status and offers no second conversion', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, `${base}/crm/leads/${made.lead}`, realm, manager);
  await expect(page.locator('dt:text-is("وضعیت") + dd')).toHaveText('تبدیل‌شده');
  await expect(page.getByRole('link', { name: 'تبدیل به فرصت فروش' })).toHaveCount(0);
  await page.goto(`${base}/crm/leads/${made.lead}/convert`);
  await expect(page.getByRole('status')).toHaveText('این سرنخ قبلاً به فرصت فروش تبدیل شده است.');
  await expect(page.getByRole('button', { name: 'تبدیل', exact: true })).toHaveCount(0);
});

test('a marketing manager sees the lead without a conversion link and is refused on the page', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page, `${base}/crm/leads/${made.lead}`, realm, marketer);
  await expect(page.getByRole('heading', { name: 'سارا احمدی' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'تبدیل به فرصت فروش' })).toHaveCount(0);
  await page.goto(`${base}/crm/leads/${made.lead}/convert`);
  await expect(page.getByTestId('forbidden')).toBeVisible();
});
