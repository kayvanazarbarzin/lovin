// T-541 in a real browser against real Keycloak and real Corteza, with the CRM projection running:
// a sales manager creates a deal on the published pipeline; dragging it two stages ahead is refused
// with the guard's reason and the card stays, a legal drag moves it. A second pipeline version
// drops the stage the deal is on: the deal keeps its pinned version's moves and goes on with the
// keyboard through its "move to" menu (the stage asks for a note). A deal on the new version is
// lost with a reason that its page shows, and its title is edited there; the deal's own timeline
// (T-579) lists the edit, the stage move with both stage names and the creation. The deal page and
// its board card name the owner (T-592). axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { startProjector } from '@lavin/crm-adapter';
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
import { expect, test, type Locator, type Page } from '@playwright/test';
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
let projector: ReturnType<typeof startProjector> | undefined;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let org: Organization;
let managerId: string;
const manager: RealmUser = { username: 'manager1', password: randomBytes(12).toString('hex') };
const made = { first: '', second: '' };

const stages = {
  new: { id: 'new', name: 'جدید', probability: 10 },
  qualified: { id: 'qualified', name: 'واجد شرایط', probability: 30 },
  proposal: { id: 'proposal', name: 'پیشنهاد', probability: 60, requiresNote: true },
  won: { id: 'won', name: 'موفق', probability: 100, outcome: 'won' as const },
  lost: { id: 'lost', name: 'ناموفق', probability: 0, outcome: 'lost' as const },
};
const v1: Pipeline = {
  key: 'b2b',
  name: 'فروش سازمانی',
  stages: [stages.new, stages.qualified, stages.proposal, stages.won, stages.lost],
  transitions: {
    new: ['qualified', 'lost'],
    qualified: ['proposal', 'lost'],
    proposal: ['won', 'lost'],
  },
};
// v2 drops the qualification stage: new deals go straight to a proposal.
const v2: Pipeline = {
  ...v1,
  stages: [stages.new, stages.proposal, stages.won, stages.lost],
  transitions: { new: ['proposal', 'lost'], proposal: ['won', 'lost'] },
};

test.describe.configure({ mode: 'serial' });

async function publish(pipeline: Pipeline) {
  const definition = CATALOG.find((item) => item.key === PIPELINES_KEY);
  if (!definition) throw new Error('pipeline setting missing');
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
  managerId = await addPerson(pool, org, {
    subject: await createRealmUser(realm, manager),
    username: manager.username,
    role: 'sales_manager',
    team: org.teamA,
  });
  projector = startProjector({
    ...backend.repository,
    pool,
    tenantId: org.tenant,
    entities: ['deal'],
    intervalMs: 300,
  });
  await syncDefinitions(pool, CATALOG);
  await publish(v1);
  const name = 'crm-deals';
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: backend.api.url, name });
});

test.afterAll(async () => {
  stopWeb(web);
  await projector?.stop();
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
const idOf = (page: Page) => new URL(page.url()).pathname.split('/').at(-1) ?? '';
const column = (page: Page, stage: string) =>
  page.locator(`[data-testid="deal-column"][data-stage-id="${stage}"]`);
const cardIn = (page: Page, stage: string, dealId: string) =>
  column(page, stage).locator(`[data-deal-id="${dealId}"]`);

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

/** A pointer drag with intermediate moves, as dnd-kit's PointerSensor needs. */
async function drag(page: Page, handle: Locator, target: Locator) {
  const from = await handle.boundingBox();
  const to = await target.boundingBox();
  if (!from || !to) throw new Error('card or column not visible');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 5 });
  await page.mouse.move(to.x + to.width / 2, to.y + 20, { steps: 15 });
  await page.mouse.up();
}

async function createDeal(page: Page, deal: { title: string; amount: string }) {
  await page.goto(`${base}/crm/deals`);
  await page.getByRole('link', { name: 'فرصت فروش جدید' }).click();
  await page.waitForURL(`${base}/crm/deals/new?pipeline=b2b`);
  await hydrated(page);
  await expectNoAxeViolations(page);
  await page.getByLabel('عنوان', { exact: true }).fill(deal.title);
  await page.getByLabel('مبلغ', { exact: true }).fill(deal.amount);
  await page.getByRole('button', { name: 'ایجاد', exact: true }).click();
  await page.waitForURL(/\/crm\/deals\/[0-9a-f-]{36}$/u);
  await hydrated(page);
  return idOf(page);
}

/** The board once the projection holds the deal (it follows a write within a second or so). */
async function openBoard(page: Page, dealId: string) {
  await expect(async () => {
    await page.goto(`${base}/crm/deals`);
    await expect(page.locator(`[data-deal-id="${dealId}"]`)).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await hydrated(page);
}

/** The manager's display name as the profile holds it after sign-in. */
async function ownerName() {
  const { rows } = await pool.query<{ name: string }>(
    'SELECT display_name AS name FROM orgs.user_profile WHERE id = $1',
    [managerId],
  );
  return rows[0]?.name ?? '';
}

test('an illegal jump is refused with the guard reason and the card stays; a legal drag moves it', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/deals`, realm, manager);
  await hydrated(page);
  await expect(page.getByRole('heading', { name: 'فروش سازمانی' })).toBeVisible();
  made.first = await createDeal(page, { title: 'سرور سازمانی', amount: '۱٬۲۵۰٬۰۰۰' });
  await expect(page.getByTestId('deal-stage')).toHaveText('جدید');
  await expect(page.locator('dl')).toContainText('۱٬۲۵۰٬۰۰۰');
  const owner = await ownerName();
  await expect(page.locator('dl')).toContainText(owner);
  await expectNoAxeViolations(page);
  await openBoard(page, made.first);
  await expect(page.locator(`[data-deal-id="${made.first}"]`)).toContainText(`مسئول: ${owner}`);
  // The draggable part of the card (dnd-kit marks it), not its link or menu.
  const handle = () => page.locator(`[data-deal-id="${made.first}"] [aria-roledescription]`);
  await drag(page, handle(), column(page, 'proposal'));
  const message = page.getByTestId('board-message');
  await expect(message).toHaveText(
    'این انتقال در پایپ‌لاین مجاز نیست؛ فرصت فروش باید از مرحله‌های میانی بگذرد.',
  );
  await expect(cardIn(page, 'new', made.first)).toBeVisible();
  await expect(cardIn(page, 'proposal', made.first)).toHaveCount(0);
  await drag(page, handle(), column(page, 'qualified'));
  await expect(message).toHaveText('کارت «سرور سازمانی» به «واجد شرایط» منتقل شد.');
  await expect(cardIn(page, 'qualified', made.first)).toBeVisible();
  await expectNoAxeViolations(page);
});

test('a deal pinned to the older version keeps its moves; a keyboard move asks for the note', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await publish(v2);
  await signIn(page, `${base}/crm/deals`, realm, manager);
  await hydrated(page);
  // The stage v2 dropped still shows, holding the deal pinned to v1.
  await expect(cardIn(page, 'qualified', made.first)).toBeVisible();
  const card = page.locator(`[data-deal-id="${made.first}"]`);
  await card.getByText('انتقال «سرور سازمانی»').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(card.getByRole('button', { name: 'پیشنهاد', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'انتقال به «پیشنهاد»' });
  await expect(dialog).toBeVisible();
  await expectNoAxeViolations(page);
  await dialog.getByLabel('یادداشت', { exact: true }).fill('پیش‌فاکتور فرستاده شد');
  await dialog.getByRole('button', { name: 'انتقال', exact: true }).press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('board-message')).toHaveText(
    'کارت «سرور سازمانی» به «پیشنهاد» منتقل شد.',
  );
  await expect(cardIn(page, 'proposal', made.first)).toBeVisible();
  await expectNoAxeViolations(page);
});

test('a deal lost with a reason shows it on its page, where its title is edited', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/deals`, realm, manager);
  await hydrated(page);
  made.second = await createDeal(page, { title: 'چاپگر', amount: '' });
  await openBoard(page, made.second);
  const card = page.locator(`[data-deal-id="${made.second}"]`);
  await card.getByText('انتقال «چاپگر»').click();
  // A deal on v2 is offered v2's moves only.
  await expect(card.getByRole('button', { name: 'واجد شرایط' })).toHaveCount(0);
  await card.getByRole('button', { name: 'ناموفق', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'انتقال به «ناموفق»' });
  await dialog.getByLabel('دلیل از دست رفتن', { exact: true }).fill('بودجه ندارند');
  await dialog.getByRole('button', { name: 'انتقال', exact: true }).click();
  await expect(cardIn(page, 'lost', made.second)).toBeVisible();
  await card.getByRole('link', { name: 'باز کردن «چاپگر»' }).click();
  await page.waitForURL(`${base}/crm/deals/${made.second}`);
  await hydrated(page);
  await expect(page.getByTestId('deal-stage')).toHaveText('ناموفق');
  await expect(page.locator('dl')).toContainText('بودجه ندارند');
  await page.getByLabel('عنوان', { exact: true }).fill('چاپگر رنگی');
  await page.getByRole('button', { name: 'ذخیرهٔ تغییرات' }).click();
  await expect(page.getByRole('status')).toHaveText('تغییرات ذخیره شد.');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('چاپگر رنگی');
  const entries = page.getByTestId('deal-timeline').getByRole('listitem');
  await expect(entries).toHaveCount(3);
  await expect(entries.nth(0)).toContainText('ویرایش');
  await expect(entries.nth(0)).toContainText('فیلدهای تغییرکرده: عنوان');
  await expect(entries.nth(1)).toContainText('تغییر مرحله');
  await expect(entries.nth(1)).toContainText('از جدید به ناموفق');
  await expect(entries.nth(2)).toContainText('فروش سازمانی');
  await expectNoAxeViolations(page);
});
