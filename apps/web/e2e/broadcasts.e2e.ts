// T-614 in a real browser against real Keycloak, real Corteza and the broadcast, CRM, channel and
// marketing APIs: a sales manager writes a message to two contacts picked by hand and may not
// approve it, and a second one to a segment; a marketing manager reads the message, approves it, and
// after the fan-out the page says who it went to and why the other was left out. A person who may
// neither send nor approve sees no link and is refused. axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import {
  broadcastFanout,
  broadcastRoutes,
  channelRoutes,
  marketingRoutes,
  segmentContacts,
} from '@lavin/api';
import { loadAccess } from '@lavin/authz';
import { handleOnce, type EventEnvelope } from '@lavin/events';
import { kekFromBytes } from '@lavin/settings';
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
  openNavGroup,
  signIn,
  startValkey,
  startWeb,
  stopWeb,
  untilHydrated,
} from './support/web-stack.ts';

disableRyukOnWindows();
test.describe.configure({ mode: 'serial', timeout: 120_000 });
const user = (username: string) => ({ username, password: randomBytes(12).toString('hex') });
const [seller, approver, viewer] = [user('seller1'), user('approver1'), user('viewer1')];
const CONSENTED = 'نسرین کاظمی';
const SILENT = 'بهرام صادقی';
const TEXT = 'سلام!\nاز شنبه همهٔ دوره‌ها نصف قیمت است.';
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let backend: Awaited<ReturnType<typeof startCrmApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let org: Organization;
let draftUrl = '';

/** A contact of the seller in Corteza and in the projection the audience is checked against. */
async function contact(subject: string, ownerUserId: string, [name, email]: [string, string]) {
  const access = await loadAccess(pool, {
    ...{ kind: 'user', groups: [], subject, tenantId: org.tenant },
  });
  const owner = { teamId: org.teamA, ownerUserId, businessUnitId: org.unit };
  const fields = { title: name, email };
  const record = await backend.repository.crm.create(access, 'contact', fields, owner);
  if (!record) throw new Error('contact not created');
  await pool.query(
    `INSERT INTO sale.crm_record
       (tenant_id, entity, record_id, revision, team_id, owner_user_id, fields, changed_at)
     VALUES ($1, 'contact', $2, 1, $3, $4, $5, now())`,
    [org.tenant, record.id, org.teamA, ownerUserId, fields],
  );
  return record.id;
}

async function seedSegment(ownerId: string) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO mktg.segment (tenant_id, business_unit_id, team_id, owner_id, name)
     VALUES ($1, $2, $3, $4, 'مشتریان ایمیل') RETURNING id`,
    [org.tenant, org.unit, org.teamA, ownerId],
  );
  const rule = { kind: 'field', field: 'email', op: 'contains', value: '@example.ir' };
  await pool.query(
    `INSERT INTO mktg.segment_version (tenant_id, segment_id, number, channel, definition, created_by)
     VALUES ($1, $2, 1, 'email', $3, $4)`,
    [org.tenant, rows[0]?.id, { match: 'all', rules: [rule] }, ownerId],
  );
}

async function seed() {
  org = await seedOrganization(pool, realm.secrets.tenantId);
  const person = async (who: typeof seller, role: string) => {
    const subject = await createRealmUser(realm, who);
    const id = await addPerson(pool, org, {
      ...{ subject, username: who.username, role, team: org.teamA },
    });
    return { subject, id };
  };
  const sender = await person(seller, 'sales_manager');
  await person(approver, 'marketing_manager');
  await person(viewer, 'viewer');
  await pool.query(
    `INSERT INTO chnl.account (tenant_id, provider, alias, display_name, status, business_unit_id)
     VALUES ($1, 'email', $2, 'خبرنامهٔ فروش', 'active', $3)`,
    [org.tenant, randomUUID(), org.unit],
  );
  const consented = await contact(sender.subject, sender.id, [CONSENTED, 'nasrin@example.ir']);
  await contact(sender.subject, sender.id, [SILENT, 'bahram@example.ir']);
  await pool.query(
    `INSERT INTO cust.consent (tenant_id, crm_contact_id, purpose, channel, granted, evidence, address)
     VALUES ($1, $2, 'marketing', 'email', true, '{"form":"newsletter"}', 'nasrin@example.ir')`,
    [org.tenant, consented],
  );
  await seedSegment(sender.id);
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
  const kek = kekFromBytes(randomBytes(32));
  backend = await startCrmApi(pool, realm.keycloakUrl, ({ audit }) => [
    broadcastRoutes({ pool, audit, segments: segmentContacts }),
    channelRoutes({ pool, audit, kek }),
    marketingRoutes({ pool, audit, webUrl: base }),
  ]);
  await seed();
  const apiUrl = backend.api.url;
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl, name: 'broadcasts' });
});

test.afterAll(async () => {
  stopWeb(web);
  await backend?.api.app.close();
  await pool?.end();
  await Promise.all([
    ...[database?.container.stop(), realm?.stop(), valkey?.container.stop()],
    backend?.corteza.stop(),
  ]);
});

/** What the worker does with the approval. */
async function fanOut() {
  const { rows } = await pool.query<Record<string, unknown>>(
    "SELECT * FROM evnt.outbox WHERE event_type = 'broadcast.approved.v1'",
  );
  const row = rows[0] ?? {};
  const event = {
    ...row,
    event_id: row['id'],
    occurred_at: (row['occurred_at'] as Date).toISOString(),
  } as unknown as EventEnvelope;
  await handleOnce({ pool, consumer: 'broadcast-fanout', handler: broadcastFanout() }, event);
}

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

/** The display name, which the sign-in took from Keycloak. */
async function sellerName() {
  const { rows } = await pool.query<{ display_name: string }>(
    'SELECT display_name FROM orgs.user_profile WHERE username = $1',
    [seller.username],
  );
  return rows[0]?.display_name ?? seller.username;
}

const facts = (page: Page, name: string) =>
  page.locator('dl > div').filter({ has: page.getByText(name, { exact: true }) });

test('a sales manager writes to contacts picked by hand and may not approve it', async ({
  page,
}) => {
  await signIn(page, `${base}/`, realm, seller);
  await openNavGroup(page, 'گفتگو و تماس');
  await page.getByRole('link', { name: 'ارسال انبوه' }).click();
  await expect(page.getByText('هنوز پیام انبوهی در این فهرست نیست.')).toBeVisible();
  await page.getByRole('link', { name: 'پیام انبوه تازه' }).click();
  const form = page.getByRole('form', { name: 'پیام انبوه تازه' });
  const create = form.getByRole('button', { name: 'ساخت پیش‌نویس' });
  await untilHydrated(create);
  await form.getByLabel('انتخاب مخاطبان').selectOption({ label: 'انتخاب دستی' });
  await create.click();
  await expect(form.getByText('دست‌کم یک مخاطب به فهرست اضافه کنید.')).toBeVisible();
  for (const name of [CONSENTED, SILENT]) {
    await form.getByLabel('مخاطب', { exact: true }).selectOption({ label: name });
    await form.getByRole('button', { name: 'افزودن به فهرست' }).click();
  }
  await expect(form.getByText('۲ مخاطب از حداکثر ۵۰ نفر')).toBeVisible();
  await create.click();
  await expect(form.getByText('موضوع ایمیل را بنویسید.')).toBeVisible();
  await form.getByLabel('موضوع ایمیل').fill('جشنوارهٔ زمستان');
  await form.getByLabel('متن پیام').fill(TEXT);
  await expectNoAxeViolations(page);
  await create.click();

  await expect(page).toHaveURL(/\/broadcasts\/[0-9a-f-]{36}$/u);
  draftUrl = page.url();
  await expect(facts(page, 'وضعیت')).toContainText('منتظر تأیید');
  await expect(facts(page, 'حساب فرستنده')).toContainText('خبرنامهٔ فروش');
  await expect(facts(page, 'مخاطبان')).toContainText('۲');
  await expect(page.getByText('سازنده نمی‌تواند پیام خودش را تأیید کند.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'تأیید و ارسال' })).toHaveCount(0);
});

test('the same person writes to a saved segment', async ({ page }) => {
  await signIn(page, `${base}/broadcasts/new`, realm, seller);
  const form = page.getByRole('form', { name: 'پیام انبوه تازه' });
  const create = form.getByRole('button', { name: 'ساخت پیش‌نویس' });
  await untilHydrated(create);
  await form.getByLabel('سگمنت مخاطبان').selectOption({ label: 'مشتریان ایمیل' });
  await form.getByLabel('موضوع ایمیل').fill('یادآوری');
  await form.getByLabel('متن پیام').fill('یادتان نرود.');
  await create.click();
  await expect(facts(page, 'مخاطبان')).toContainText('۲');
  await page.getByRole('link', { name: 'همهٔ پیام‌های انبوه' }).click();
  await expect(page.getByRole('table').locator('tbody tr')).toHaveText([
    /یادآوری.*منتظر تأیید/u,
    /جشنوارهٔ زمستان.*منتظر تأیید/u,
  ]);
});

test('a second person reads and approves it, and sees who it went to', async ({ page }) => {
  await signIn(page, `${base}/broadcasts?status=draft`, realm, approver);
  await expect(page.getByRole('link', { name: 'پیام انبوه تازه' })).toHaveCount(0);
  const row = page.getByRole('row').filter({ hasText: 'جشنوارهٔ زمستان' });
  await expect(row).toContainText('خبرنامهٔ فروش');
  await expect(row).toContainText(await sellerName());
  await expectNoAxeViolations(page);
  await row.getByRole('link').click();
  await expect(page).toHaveURL(draftUrl);
  await expect(page.getByText('از شنبه همهٔ دوره‌ها نصف قیمت است.')).toBeVisible();
  const approve = page.getByRole('button', { name: 'تأیید و ارسال' });
  await untilHydrated(approve);
  await approve.click();
  const dialog = page.getByRole('dialog', { name: 'این پیام برای ۲ مخاطب ارسال شود؟' });
  await expect(dialog).toContainText('پس گرفته نمی‌شود');
  await dialog.getByRole('button', { name: 'بله، ارسال شود' }).click();
  await expect(facts(page, 'وضعیت')).toContainText('تأییدشده');
  await expect(page.getByText('گیرندگان در حال بررسی‌اند')).toBeVisible();
  await expect(approve).toHaveCount(0);

  await fanOut();
  await page.getByRole('link', { name: 'تازه کردن نتیجه' }).click();
  await expect(facts(page, 'به صف ارسال رفت')).toContainText('۱');
  await expect(facts(page, 'بدون رضایت بازاریابی')).toContainText('۱');
  await expectNoAxeViolations(page);
});

test('a person who may neither send nor approve sees no link and is refused', async ({ page }) => {
  await signIn(page, `${base}/broadcasts`, realm, viewer);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('ارسال انبوه');
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByRole('navigation').locator('a[href="/broadcasts"]')).toHaveCount(0);
  await page.goto(draftUrl);
  await expect(page.getByText('نصف قیمت')).toHaveCount(0);
});
