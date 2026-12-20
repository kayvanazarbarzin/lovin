// T-578 in a real browser against real Keycloak and real Corteza: the CRM pickers search past the
// first 200 records in scope. With 201 contacts the oldest is not offered on the new-deal page;
// searching its name (typed with Arabic ي/ك and a ZWNJ) offers it, the pick survives a search
// with no match, Enter in the search box does not submit the form, and the saved deal shows the
// contact. On the new-contact page an account search narrows the choices and the saved contact
// shows the account. axe finds nothing on either page.
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { loadAccess, type Access } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import {
  activateVersion,
  CATALOG,
  insertVersion,
  PIPELINES_KEY,
  settingRef,
  syncDefinitions,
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
let access: Access;
const manager: RealmUser = { username: 'manager1', password: randomBytes(12).toString('hex') };
const target = { name: 'بهرام نیک‌نام', id: '' };
const DEAL_TITLE = 'قرارداد نگهداری';

test.describe.configure({ mode: 'serial' });

async function publishPipeline(actorId: string) {
  const definition = CATALOG.find((item) => item.key === PIPELINES_KEY);
  if (!definition) throw new Error('pipeline setting missing');
  await syncDefinitions(pool, CATALOG);
  const ref = settingRef(definition, org.tenant, 'prod');
  const stages = [
    { id: 'new', name: 'جدید', probability: 10 },
    { id: 'won', name: 'موفق', probability: 100, outcome: 'won' },
  ];
  const pipeline = { key: 'b2b', name: 'فروش سازمانی', stages, transitions: { new: ['won'] } };
  const value = { pipelines: [pipeline] };
  const client = await pool.connect();
  try {
    const version = await insertVersion(client, ref, { value, actorId, status: 'draft' });
    await activateVersion(client, ref, version.id, { from: 'draft', replaced: 'superseded' });
  } finally {
    client.release();
  }
}

/** A record of the manager's team in Corteza (name field `title`); its Lavin id. */
async function seed(entity: 'contact' | 'account', title: string, ownerUserId: string) {
  const owner = { teamId: org.teamA, ownerUserId, businessUnitId: org.unit };
  const record = await backend.repository.crm.create(access, entity, { title }, owner);
  if (!record) throw new Error(`${entity} not created`);
  return recordAggregateId(org.tenant, entity, record.id);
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
  const subject = await createRealmUser(realm, manager);
  const managerId = await addPerson(pool, org, {
    subject,
    username: manager.username,
    role: 'sales_manager',
    team: org.teamA,
  });
  access = await loadAccess(pool, { kind: 'user', groups: [], subject, tenantId: org.tenant });
  await publishPipeline(managerId);
  // The target is the oldest, so the newest-first list of 200 leaves it out.
  target.id = await seed('contact', target.name, managerId);
  for (let batch = 0; batch < 10; batch += 1)
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        seed('contact', `مخاطب نمونه ${batch * 20 + index + 1}`, managerId),
      ),
    );
  await seed('account', 'آریا صنعت', managerId);
  await seed('account', 'پارس فولاد', managerId);
  const name = 'record-picker';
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

test('a contact past the first 200 is found by search and linked to a new deal', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/deals`, realm, manager);
  await page.goto(`${base}/crm/deals/new?pipeline=b2b`);
  const create = page.getByRole('button', { name: 'ایجاد', exact: true });
  await untilHydrated(create);
  const contact = page.getByLabel('مخاطب', { exact: true });
  await expect(contact.locator('option')).toHaveCount(201);
  await expect(contact.locator('option', { hasText: 'بهرام' })).toHaveCount(0);
  await page.getByLabel('عنوان', { exact: true }).fill(DEAL_TITLE);
  const search = page.getByLabel('جستجوی مخاطب', { exact: true });
  await search.fill('نيك‌نام');
  await expect(contact.locator('option')).toHaveText(['بدون مخاطب', target.name]);
  await contact.selectOption({ label: target.name });
  await search.press('Enter');
  await search.fill('ناموجود');
  await expect(page.getByText('موردی پیدا نشد.')).toBeVisible();
  await expect(contact.locator('option')).toHaveText(['بدون مخاطب', target.name]);
  await expect(contact).toHaveValue(target.id);
  await expect(page).toHaveURL(`${base}/crm/deals/new?pipeline=b2b`);
  await expectNoAxeViolations(page);
  await create.click();
  await page.waitForURL(/\/crm\/deals\/[0-9a-f-]{36}$/u, { timeout: 60_000 });
  await expect(page.getByRole('heading', { name: DEAL_TITLE })).toBeVisible();
  await expect(page.getByRole('link', { name: target.name })).toBeVisible();
  // Enter in the search box made no deal of its own.
  const deals = await backend.repository.crm.list(access, 'deal', { limit: 10, text: DEAL_TITLE });
  expect(deals.items).toHaveLength(1);
});

test('an account search narrows the choices on the new-contact page', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, `${base}/crm/contacts/new`, realm, manager);
  const create = page.getByRole('button', { name: 'ایجاد', exact: true });
  await untilHydrated(create);
  const account = page.getByLabel('حساب', { exact: true });
  await expect(account.locator('option')).toHaveCount(3);
  await page.getByLabel('جستجوی حساب', { exact: true }).fill('آریا');
  await expect(account.locator('option')).toHaveText(['بدون حساب', 'آریا صنعت']);
  await account.selectOption({ label: 'آریا صنعت' });
  await page.getByLabel('نام', { exact: true }).fill('نگار صالحی');
  await expectNoAxeViolations(page);
  await create.click();
  await page.waitForURL(/\/crm\/contacts\/[0-9a-f-]{36}$/u, { timeout: 60_000 });
  await expect(page.getByRole('link', { name: 'آریا صنعت' })).toBeVisible({ timeout: 60_000 });
});
