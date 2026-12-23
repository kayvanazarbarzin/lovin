// T-585 in a real browser against real Keycloak, real Corteza and the CRM, CTI and support API (no
// PBX), with `feature.cti.queues` on. A support supervisor with extension 101 opens a contact whose
// phone was typed with Persian digits: the form starts with it, a time yesterday is refused on the
// page and nothing is written, and tomorrow 10:30 Tehran is booked once although the button is
// double-clicked. On a case page without a contact the number is typed and the booking points at
// the case; a case linked to the contact shows it as a link and starts the form with its phone
// (T-588). The booked call is listed under the form and cancelled there, and «my scheduled calls»
// lists both calls with the record each came from (T-591). «Call now» on the contact page asks for
// one call to its phone at once although double-clicked (T-600), and the contact's 360 view shows both
// calls with their status (T-609). A viewer of the same contact, without `cti.call.dial`, has no form
// and no list. axe finds nothing on any of these pages.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { ctiRoutes, supportRoutes } from '@lavin/api';
import { loadAccess } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import { fromJalali, jalaliOf, TEHRAN } from '@lavin/i18n';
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
  confirmAction,
  openNavGroup,
  createRealmUser,
  type RealmUser,
  signIn,
  startValkey,
  startWeb,
  stopWeb,
  untilHydrated,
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
const supervisor: RealmUser = { username: 'super1', password: randomBytes(12).toString('hex') };
const viewer: RealmUser = { username: 'viewer1', password: randomBytes(12).toString('hex') };
const contact = { name: 'نسرین کاظمی', phone: '۰۹۱۲ ۱۲۳ ۴۵۶۷', id: '', ref: '' };
const caseId = randomUUID();
const linkedCaseId = randomUUID();
const DAY = 24 * 3600 * 1000;

test.describe.configure({ mode: 'serial', timeout: 180_000 });

/** The flag, a connected PBX and extension 101 for the supervisor. */
async function seedCallCenter(supervisorId: string) {
  await syncDefinitions(pool, CATALOG);
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.cti.queues', $1, 'prod', 'true', 1, 'active', $2)`,
    [org.tenant, supervisorId],
  );
  const connection = await pool.query<{ id: string }>(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port, status)
     VALUES ($1, 'PBX مرکزی', 'pbx.internal', 5038, 'connected') RETURNING id`,
    [org.tenant],
  );
  await pool.query(
    `INSERT INTO call.agent_extension (tenant_id, connection_id, extension, user_id)
     VALUES ($1, $2, '101', $3)`,
    [org.tenant, connection.rows[0]?.id, supervisorId],
  );
}

/** The contact in Corteza, made by a sales manager of team A (the supervisor may not create). */
async function seedContact() {
  const subject = randomUUID();
  const seller = await addPerson(pool, org, {
    subject,
    username: 'seller1',
    role: 'sales_manager',
    team: org.teamA,
  });
  const access = await loadAccess(pool, {
    kind: 'user',
    groups: [],
    subject,
    tenantId: org.tenant,
  });
  const owner = { teamId: org.teamA, ownerUserId: seller, businessUnitId: org.unit };
  const fields = { title: contact.name, phone: contact.phone };
  const record = await backend.repository.crm.create(access, 'contact', fields, owner);
  if (!record) throw new Error('contact not created');
  contact.id = recordAggregateId(org.tenant, 'contact', record.id);
  contact.ref = record.id;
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
  backend = await startCrmApi(pool, realm.keycloakUrl, (deps) => [
    ctiRoutes({ pool: deps.pool, audit: deps.audit }),
    supportRoutes({ pool: deps.pool, audit: deps.audit }),
  ]);
  org = await seedOrganization(pool, realm.secrets.tenantId);
  const person = async (user: RealmUser, role: string) =>
    addPerson(pool, org, {
      subject: await createRealmUser(realm, user),
      username: user.username,
      role,
      team: org.teamA,
    });
  const supervisorId = await person(supervisor, 'support_supervisor');
  await person(viewer, 'viewer');
  await seedCallCenter(supervisorId);
  await seedContact();
  await pool.query(
    `INSERT INTO care.ticket (id, tenant_id, title, source, status, team_id, business_unit_id)
     VALUES ($1, $2, 'قطعی سرویس', 'phone', 'new', $3, $4)`,
    [caseId, org.tenant, org.teamA, org.unit],
  );
  await pool.query(
    `INSERT INTO care.ticket (id, tenant_id, title, source, status, team_id, business_unit_id,
                              crm_contact_id)
     VALUES ($1, $2, 'پیگیری قرارداد', 'phone', 'new', $3, $4, $5)`,
    [linkedCaseId, org.tenant, org.teamA, org.unit, contact.ref],
  );
  const name = 'schedule-call';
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

/** A Tehran day `days` from today as the day field takes it, and that day at `time` in UTC. */
function tehranDay(days: number, time: string) {
  const { year, month, day } = jalaliOf(new Date(Date.now() + days * DAY), TEHRAN);
  const [hour, minute] = time.split(':').map(Number);
  const pad = (value: number) => String(value).padStart(2, '0');
  const due = fromJalali({ year, month, day, hour: hour ?? 0, minute: minute ?? 0 }, TEHRAN);
  return { text: `${year}/${pad(month)}/${pad(day)}`, due: due.toISOString() };
}

async function fillWhen(page: Page, when: { text: string }, time: string) {
  const form = page.getByRole('form', { name: 'زمان‌بندی تماس' });
  const day = form.getByLabel('روز', { exact: true });
  await day.fill(when.text);
  await day.press('Tab');
  await form.getByLabel('ساعت (به وقت تهران)').fill(time);
  return form;
}

const callStatus = async (number: string) =>
  (
    await pool.query<{ status: string }>('SELECT status FROM call.dial_request WHERE number = $1', [
      number,
    ])
  ).rows.map((row) => row.status);

const callList = (page: Page) => page.getByRole('table', { name: 'تماس‌های زمان‌بندی‌شده' });

const dialRequests = async () =>
  (
    await pool.query<{
      number: string;
      extension: string;
      related_type: string;
      related_id: string;
      due_at: Date | null;
    }>(
      `SELECT number, extension, related_type, related_id, due_at
         FROM call.dial_request ORDER BY requested_at`,
    )
  ).rows.map((row) => ({ ...row, due_at: row.due_at?.toISOString() ?? null }));

test('books a call to the contact once, after refusing a time in the past', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/contacts/${contact.id}`, realm, supervisor);
  // The first visit of the contact page can be slow on a CI runner.
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText(contact.name, { timeout: 60_000 });
  const submit = page.getByRole('button', { name: 'زمان‌بندی', exact: true });
  await untilHydrated(submit);
  const form = await fillWhen(page, tehranDay(-1, '10:30'), '10:30');
  await expect(form.getByLabel('شماره', { exact: true })).toHaveValue(contact.phone);
  await submit.click();
  await expect(form.getByRole('alert')).toHaveText(
    'این زمان گذشته است؛ زمانی در آینده انتخاب کنید.',
  );
  expect(await dialRequests()).toEqual([]);
  const tomorrow = tehranDay(1, '10:30');
  await fillWhen(page, tomorrow, '10:30');
  await submit.dblclick();
  await expect(form.getByText(/^تماس با 09121234567 برای .+ زمان‌بندی شد\.$/u)).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(await dialRequests()).toEqual([
    {
      number: '09121234567',
      extension: '101',
      related_type: 'contact',
      related_id: contact.id,
      due_at: tomorrow.due,
    },
  ]);
  const row = callList(page).getByRole('row').filter({ hasText: '09121234567' });
  await expect(row).toContainText('در انتظار');
  await expectNoAxeViolations(page);
  await row.getByRole('button', { name: /^لغو تماس با 09121234567 در / }).click();
  await confirmAction(page, 'لغو تماس');
  await expect(page.getByText('تماس با 09121234567 لغو شد.')).toBeVisible();
  await expect(row).toContainText('لغو شد');
  await expect(row.getByRole('button')).toHaveCount(0);
  expect(await callStatus('09121234567')).toEqual(['cancelled']);
});

test('books a call back from a case with a typed number', async ({ page }) => {
  await signIn(page, `${base}/support/cases/${caseId}`, realm, supervisor);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('قطعی سرویس');
  const submit = page.getByRole('button', { name: 'زمان‌بندی', exact: true });
  await untilHydrated(submit);
  const tomorrow = tehranDay(1, '11:00');
  const form = await fillWhen(page, tomorrow, '11:00');
  const number = form.getByLabel('شماره', { exact: true });
  await expect(number).toHaveValue('');
  await number.fill('۰۲۱-۸۸۸۸ ۱۲۳۴');
  await submit.click();
  await expect(form.getByText(/^تماس با 02188881234 برای .+ زمان‌بندی شد\.$/u)).toBeVisible();
  const rows = await dialRequests();
  expect(rows.at(-1)).toEqual({
    number: '02188881234',
    extension: '101',
    related_type: 'case',
    related_id: caseId,
    due_at: tomorrow.due,
  });
  await expectNoAxeViolations(page);
});

test("links the case's contact and starts the form with its phone", async ({ page }) => {
  await signIn(page, `${base}/support/cases/${linkedCaseId}`, realm, supervisor);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('پیگیری قرارداد');
  const link = page.getByRole('link', { name: contact.name });
  await expect(link).toHaveAttribute('href', `/crm/contacts/${contact.id}`);
  await untilHydrated(page.getByRole('button', { name: 'زمان‌بندی', exact: true }));
  const form = page.getByRole('form', { name: 'زمان‌بندی تماس' });
  await expect(form.getByLabel('شماره', { exact: true })).toHaveValue(contact.phone);
  await expectNoAxeViolations(page);
});

test('lists my scheduled calls with the record each was booked from', async ({ page }) => {
  await signIn(page, `${base}/`, realm, supervisor);
  await openNavGroup(page, 'گفتگو و تماس');
  await page.getByRole('link', { name: 'تماس‌های زمان‌بندی‌شدهٔ من' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('تماس‌های زمان‌بندی‌شدهٔ من');
  const rows = callList(page).getByRole('row');
  const toContact = rows.filter({ hasText: '09121234567' });
  await expect(toContact).toContainText('لغو شد');
  await expect(toContact.getByRole('link', { name: 'مخاطب' })).toHaveAttribute(
    'href',
    `/crm/contacts/${contact.id}`,
  );
  const toCase = rows.filter({ hasText: '02188881234' });
  await expect(toCase).toContainText('در انتظار');
  await expect(toCase.getByRole('link', { name: 'پرونده' })).toHaveAttribute(
    'href',
    `/support/cases/${caseId}`,
  );
  await expectNoAxeViolations(page);
});

test('calls the contact now, once although double-clicked', async ({ page }) => {
  await signIn(page, `${base}/crm/contacts/${contact.id}`, realm, supervisor);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(contact.name);
  const form = page.getByRole('form', { name: 'تماس فوری' });
  const submit = form.getByRole('button', { name: 'تماس بگیر' });
  await untilHydrated(submit);
  await expect(form.getByLabel('شماره', { exact: true })).toHaveValue(contact.phone);
  await submit.dblclick();
  const done = 'درخواست تماس با 09121234567 ثبت شد؛ تلفن داخلی شما به‌زودی زنگ می‌خورد.';
  await expect(form.getByText(done)).toBeVisible();
  await page.waitForLoadState('networkidle');
  const now = (await dialRequests()).filter((row) => row.due_at === null);
  const own = { number: '09121234567', extension: '101', related_id: contact.id };
  expect(now).toEqual([{ ...own, related_type: 'contact', due_at: null }]);
  await page.reload();
  const calls = page.getByTestId('timeline').getByRole('listitem').filter({ hasText: 'تماس' });
  await expect(calls).toHaveText([/لغو شد/u, /در انتظار/u]); // the cancelled one was for tomorrow
  await expectNoAxeViolations(page);
});

test('shows no form to a viewer of the contact without cti.call.dial', async ({ page }) => {
  await signIn(page, `${base}/crm/contacts/${contact.id}`, realm, viewer);
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText(contact.name, { timeout: 60_000 });
  await expect(page.getByRole('form', { name: 'زمان‌بندی تماس' })).toHaveCount(0);
  await expect(page.getByRole('form', { name: 'تماس فوری' })).toHaveCount(0);
  await expect(callList(page)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'تماس‌های زمان‌بندی‌شدهٔ من' })).toHaveCount(0);
  await page.goto(`${base}/cti/scheduled`);
  await expect(page.getByTestId('forbidden')).toBeVisible();
});
