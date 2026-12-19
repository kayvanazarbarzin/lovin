// T-574 in a real browser against real Keycloak, Corteza and the meetings API (room tokens signed
// with the tenant's Jitsi secret; the Jitsi address is answered by the test, no Jitsi runs): a
// sales manager makes a meeting on a deal page with a colleague and a guest, lands on its page with
// both invitees, enters the room in a new tab (a token for this room only) and issues the guest's
// link. The invited colleague sees it under upcoming and opens it; a manager of another team gets
// "forbidden"; a meeting that ended is listed under past and its page says it has ended. axe finds
// nothing on the list, the meeting page and the deal page.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { JITSI_SECRET, jitsiMinter, meetingRoutes } from '@lavin/api';
import { loadAccess } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import { jalaliOf, TEHRAN } from '@lavin/i18n';
import { kekFromBytes, storeSecret } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import { decodeJwt } from 'jose';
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
const JITSI = 'http://jitsi.e2e.test';
const kek = kekFromBytes(randomBytes(32));
const password = () => randomBytes(12).toString('hex');
const manager: RealmUser = { username: 'manager1', password: password() };
const agent: RealmUser = { username: 'agent1', password: password() };
const other: RealmUser = { username: 'manager2', password: password() };
const made = { deal: '', meeting: '', ended: '', managerId: '', agentId: '' };

test.describe.configure({ mode: 'serial' });

async function createDeal(subject: string, ownerId: string) {
  const access = await loadAccess(pool, {
    kind: 'user',
    groups: [],
    subject,
    tenantId: org.tenant,
  });
  const deal = await backend.repository.crm.create(
    access,
    'deal',
    { title: 'سرور سازمانی' },
    { teamId: org.teamA, businessUnitId: org.unit, ownerUserId: ownerId },
  );
  if (!deal) throw new Error('deal not created');
  return recordAggregateId(org.tenant, 'deal', deal.id);
}

/** A team A meeting of the deal that ended yesterday. */
async function seedEndedMeeting() {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO meet.meeting (tenant_id, room_name, title, related_type, related_id, team_id,
       business_unit_id, created_by, starts_at, ends_at)
     VALUES ($1, $2, 'جلسهٔ دیروز', 'deal', $3, $4, $5, $6, now() - interval '25 hours',
       now() - interval '24 hours') RETURNING id`,
    [org.tenant, randomUUID().replaceAll('-', ''), made.deal, org.teamA, org.unit, made.managerId],
  );
  return rows[0]?.id ?? '';
}

async function person(user: RealmUser, role: string, team: string) {
  const subject = await createRealmUser(realm, user);
  const id = await addPerson(pool, org, { subject, username: user.username, role, team });
  return { subject, id };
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
  const config = { publicUrl: `${JITSI}/`, appId: 'lavin', domain: 'meet.jitsi' };
  backend = await startCrmApi(pool, realm.keycloakUrl, (deps) => [
    meetingRoutes({ ...deps, minter: jitsiMinter({ pool: deps.pool, kek, config }) }),
  ]);
  org = await seedOrganization(pool, realm.secrets.tenantId);
  await storeSecret(pool, kek, { tenantId: org.tenant, name: JITSI_SECRET }, password());
  const lead = await person(manager, 'sales_manager', org.teamA);
  made.managerId = lead.id;
  made.agentId = (await person(agent, 'sales_agent', org.teamA)).id;
  await person(other, 'sales_manager', org.teamB);
  made.deal = await createDeal(lead.subject, lead.id);
  made.ended = await seedEndedMeeting();
  const name = 'meetings';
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
const pad = (value: number) => String(value).padStart(2, '0');

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

/** Today in Tehran, from an hour ago (not before midnight) for two hours (not past 23:59). */
function todaysSlot() {
  const now = new Date();
  const today = jalaliOf(now, TEHRAN);
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: TEHRAN,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(now);
  const [hour = 0, minute = 0] = clock.split(':').map(Number);
  const start = Math.max(0, hour * 60 + minute - 60);
  const end = Math.min(23 * 60 + 59, start + 120);
  const time = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
  return {
    day: `${today.year}/${pad(today.month)}/${pad(today.day)}`,
    start: time(start),
    end: time(end),
  };
}

async function fillMeeting(page: Page) {
  const form = page.getByRole('group', { name: 'جلسهٔ جدید' });
  await untilHydrated(form.getByRole('button', { name: 'ساخت جلسه' }));
  await form.getByLabel('عنوان جلسه').fill('جلسهٔ معرفی محصول');
  const slot = todaysSlot();
  const day = form.getByLabel('روز', { exact: true });
  await day.fill(slot.day);
  await day.press('Tab');
  await form.getByLabel('ساعت شروع').fill(slot.start);
  await form.getByLabel('ساعت پایان').fill(slot.end);
  await form.getByRole('checkbox', { name: agent.username }).check();
  await form.getByRole('button', { name: 'افزودن مهمان' }).click();
  await form.getByLabel('نام مهمان ۱').fill('سارا احمدی');
  await form.getByLabel('ایمیل مهمان ۱ (اختیاری)').fill('sara@example.test');
  return form;
}

async function roomName(meetingId: string) {
  const { rows } = await pool.query<{ room_name: string }>(
    'SELECT room_name FROM meet.meeting WHERE id = $1',
    [meetingId],
  );
  return rows[0]?.room_name ?? '';
}

/** The join link opens a new tab that goes to the room address, with this person's token for this
 * room. No Jitsi answers there (and a route does not catch a redirect in a noopener tab), so the
 * tab's navigation request itself is checked. */
async function enterRoom(page: Page, room: string) {
  const context = page.context();
  const toRoom = context.waitForEvent('request', {
    predicate: (request) => request.url().startsWith(`${JITSI}/`),
    timeout: 60_000,
  });
  const [tab] = await Promise.all([
    context.waitForEvent('page', { timeout: 60_000 }),
    page.getByRole('link', { name: 'ورود به جلسه' }).click(),
  ]);
  const request = await toRoom;
  expect(request.isNavigationRequest()).toBe(true);
  expect(request.frame().page()).toBe(tab);
  const address = new URL(request.url());
  expect(address.pathname).toBe(`/${room}`);
  expect(decodeJwt(address.searchParams.get('jwt') ?? '')).toMatchObject({
    room,
    context: { user: { id: made.managerId, moderator: true } },
  });
  await tab.close();
}

test('a sales manager makes a meeting on a deal, enters its room and issues the guest link', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/crm/deals/${made.deal}`, realm, manager);
  await hydrated(page);
  await expect(page.getByRole('heading', { name: 'جلسه‌ها' })).toBeVisible();
  await expectNoAxeViolations(page);
  const form = await fillMeeting(page);
  await form.getByRole('button', { name: 'ساخت جلسه' }).click();
  await page.waitForURL(/\/meetings\/[0-9a-f-]{36}$/u, { timeout: 60_000 });
  made.meeting = new URL(page.url()).pathname.split('/').at(-1) ?? '';
  await hydrated(page);
  await expect(page.getByRole('heading', { name: 'جلسهٔ معرفی محصول' })).toBeVisible();
  const invitees = page.getByRole('region', { name: 'دعوت‌شده‌ها' });
  await expect(invitees.getByRole('listitem')).toHaveCount(2);
  await expect(invitees).toContainText(`${agent.username} · همکار`);
  await expect(invitees).toContainText('سارا احمدی · مهمان');
  await expectNoAxeViolations(page);

  const room = await roomName(made.meeting);
  await enterRoom(page, room);
  const guest = invitees.getByRole('listitem').filter({ hasText: 'سارا احمدی' });
  const issue = guest.getByRole('button', { name: 'ساخت پیوند ورود مهمان' });
  await untilHydrated(issue);
  await issue.click();
  const link = guest.getByLabel('پیوند ورود سارا احمدی');
  await expect(link).toHaveValue(new RegExp(`^${JITSI}/${room}\\?jwt=`, 'u'));
  await expectNoAxeViolations(page);
});

test('the invited colleague sees it under upcoming; another team is refused', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/meetings`, realm, agent);
  await hydrated(page);
  await expect(page.getByRole('heading', { name: 'جلسه‌ها', level: 1 })).toBeVisible();
  const upcoming = page.getByRole('table', { name: 'پیش رو' });
  await expect(upcoming.getByRole('row')).toHaveCount(2);
  await expect(upcoming.getByRole('link', { name: 'ورود به جلسه' })).toBeVisible();
  await expectNoAxeViolations(page);
  await upcoming.getByRole('link', { name: 'جلسهٔ معرفی محصول' }).click();
  await page.waitForURL(`${base}/meetings/${made.meeting}`, { timeout: 60_000 });
  await expect(page.getByRole('heading', { name: 'جلسهٔ معرفی محصول' })).toBeVisible();
  // A sales agent holds meeting.room.create on their team (matrix), so the guest link is offered.
  await expect(page.getByRole('button', { name: 'ساخت پیوند ورود مهمان' })).toHaveCount(1);

  await page.context().clearCookies();
  await signIn(page, `${base}/meetings/${made.meeting}`, realm, other);
  await expect(page.getByTestId('forbidden')).toHaveText('به این بخش دسترسی ندارید.');
  await page.goto(`${base}/meetings`);
  await expect(page.getByText('جلسه‌ای در این فهرست نیست.')).toBeVisible();
});

test('a meeting that ended is listed under past and cannot be entered', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/meetings?when=past`, realm, manager);
  await hydrated(page);
  const past = page.getByRole('table', { name: 'گذشته' });
  await expect(past.getByRole('row').filter({ hasText: 'جلسهٔ دیروز' })).toContainText(
    'پایان یافته',
  );
  await expectNoAxeViolations(page);
  // A cursor the API refuses (stale or edited address) shows the first page, not an error.
  await page.goto(`${base}/meetings?when=past&cursor=bm9wZQ`);
  await expect(past.getByRole('row').filter({ hasText: 'جلسهٔ دیروز' })).toBeVisible();
  // The join route itself refuses an ended meeting and comes back with the reason.
  await page.goto(`${base}/meetings/${made.ended}/join`);
  await page.waitForURL(`${base}/meetings/${made.ended}?join=ended`, { timeout: 60_000 });
  // Next's route announcer is an alert too: look inside the page's own content.
  await expect(page.locator('main').getByRole('alert')).toHaveText(
    'این جلسه تمام شده است و دیگر نمی‌شود وارد آن شد.',
  );
  await expect(page.getByRole('button', { name: 'ساخت پیوند ورود مهمان' })).toHaveCount(0);
});
