// T-518 in a real browser against real Keycloak and the content API, with
// `feature.content.transcripts` on: a content creator opens the speech-to-text transcript of a
// video, corrects a segment and saves version 2, and reads a video script in the teleprompter —
// it scrolls once started and mirrors on request. axe finds nothing on the transcript list, the
// editor or the teleprompter.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { contentRoutes } from '@lavin/api';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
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
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let tenant: string;
const unit = randomUUID();
const ids = { video: '', transcript: '', draft: '' };
const creator: RealmUser = { username: 'subs1', password: randomBytes(12).toString('hex') };

test.describe.configure({ mode: 'serial' });

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function person(subject: string) {
  const id = await one(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source,
       business_unit_id) VALUES ($1, $2, $3, $3, 'local', $4) RETURNING id`,
    [tenant, subject, creator.username, unit],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'business_unit', $3 FROM auth.role
      WHERE tenant_id IS NULL AND key = 'content_creator'`,
    [tenant, id, unit],
  );
  return id;
}

/** A video whose speech-to-text transcript has three segments. */
async function seedTranscript(owner: string) {
  ids.video = await one(
    `INSERT INTO cntn.asset (tenant_id, business_unit_id, kind, title, owner_id)
     VALUES ($1, $2, 'video', 'آموزش لاوین', $3) RETURNING id`,
    [tenant, unit, owner],
  );
  await pool.query(
    `INSERT INTO cntn.asset_version (tenant_id, asset_id, number, object_key, file_name, file_type,
       media_type, size_bytes, scan_status, created_by)
     VALUES ($1, $2, 1, $3, 'intro.webm', 'webm', 'video/webm', 4096, 'clean', $4)`,
    [tenant, ids.video, `${tenant}/assets/${randomUUID()}`, owner],
  );
  ids.transcript = await one(
    `INSERT INTO cntn.transcript (tenant_id, business_unit_id, asset_id, language, created_by)
     VALUES ($1, $2, $3, 'fa', $4) RETURNING id`,
    [tenant, unit, ids.video, owner],
  );
  const segments = [
    { start: 0, end: 2.5, text: 'سلام به آموزش لاوین خوش امدید', confidence: 0.82 },
    { start: 3, end: 7.25, text: 'امروز پیگیری مشتریان را با هم می‌بینیم.', confidence: 0.94 },
    { start: 8, end: 11, text: 'Lavin CRM روی سرور خود شرکت اجرا می‌شود.', confidence: 0.9 },
  ];
  await pool.query(
    `INSERT INTO cntn.transcript_version (tenant_id, transcript_id, number, segments, origin, ai,
       created_by) VALUES ($1, $2, 1, $3, 'stt', $4, $5)`,
    [tenant, ids.transcript, JSON.stringify(segments), { model_version: 'test' }, owner],
  );
}

async function seedScript(owner: string) {
  const brand = await one(
    "INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'برند') RETURNING id",
    [tenant, unit],
  );
  ids.draft = await one(
    `INSERT INTO cntn.draft (tenant_id, business_unit_id, brand_id, format, title, owner_id)
     VALUES ($1, $2, $3, 'video_script', 'متن ویدئوی معرفی', $4) RETURNING id`,
    [tenant, unit, brand, owner],
  );
  const block = (type: string, text: string) => ({ type, dir: 'auto', text, asset_id: null });
  const lines = Array.from({ length: 30 }, (_, index) => `جملهٔ شمارهٔ ${index + 1} از متن ویدئو.`);
  const body = { blocks: [block('heading', 'معرفی لاوین'), block('paragraph', lines.join('\n'))] };
  await pool.query(
    `INSERT INTO cntn.draft_version (draft_id, number, tenant_id, body, created_by)
     VALUES ($1, 1, $2, $3, $4)`,
    [ids.draft, tenant, body, owner],
  );
}

async function seed(subject: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  const writer = await person(subject);
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.content.transcripts', $1, 'prod', 'true', 1, 'active', $2)`,
    [tenant, writer],
  );
  await seedTranscript(writer);
  await seedScript(writer);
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
  tenant = realm.secrets.tenantId;
  await syncDefinitions(pool, CATALOG);
  await seed(await createRealmUser(realm, creator));
  api = await startApi(pool, realm.keycloakUrl, (audit) => [contentRoutes({ pool, audit })]);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'subs' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([realm?.stop(), valkey?.container.stop(), database?.container.stop()]);
});

const hydrated = (page: Page) => page.waitForLoadState('networkidle');

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

test('the transcript of a video is corrected and saved as a new version', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/content/assets/${ids.video}/transcripts`, realm, creator);
  await hydrated(page);
  await expect(page.getByRole('heading', { name: 'متن و زیرنویس ویدئو' })).toBeVisible();
  await expect(page.getByRole('table')).toContainText('تبدیل گفتار به متن');
  await expectNoAxeViolations(page);
  await page.getByRole('link', { name: 'فارسی' }).click();
  await expect(page.getByRole('heading', { name: 'متن گفتار' })).toBeVisible();
  await hydrated(page);
  const form = page.getByRole('form', { name: 'ویرایش متن گفتار' });
  await expect(form.getByTestId('transcript-segment')).toHaveCount(3);
  await expect(page.getByRole('link', { name: 'دریافت زیرنویس SRT' })).toBeVisible();
  await expectNoAxeViolations(page);
  await form.getByLabel('متن بخش ۱').fill('سلام، به آموزش لاوین خوش آمدید.');
  await form.getByRole('button', { name: 'ذخیرهٔ نسخهٔ تازه' }).click();
  await expect(form.getByRole('status')).toContainText('نسخهٔ ۲ ذخیره شد.');
  const { rows } = await pool.query<{ number: number; origin: string; text: string }>(
    `SELECT number, origin, segments -> 0 ->> 'text' AS text FROM cntn.transcript_version
      WHERE transcript_id = $1 ORDER BY number`,
    [ids.transcript],
  );
  expect(rows.map((row) => [row.number, row.origin, row.text])).toEqual([
    [1, 'stt', 'سلام به آموزش لاوین خوش امدید'],
    [2, 'person', 'سلام، به آموزش لاوین خوش آمدید.'],
  ]);
  await expectNoAxeViolations(page);
});

test('a video script scrolls in the teleprompter and mirrors on request', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/content/drafts/${ids.draft}`, realm, creator);
  await hydrated(page);
  await page.getByRole('link', { name: 'نمایش در تله‌پرامپتر' }).click();
  await expect(page.getByRole('heading', { name: 'تله‌پرامپتر' })).toBeVisible();
  await hydrated(page);
  const screen = page.getByRole('region', { name: 'متن تله‌پرامپتر' });
  await expect(screen).toContainText('جملهٔ شمارهٔ 30 از متن ویدئو.');
  await expectNoAxeViolations(page);
  await page.getByRole('button', { name: 'شروع' }).click();
  await expect
    .poll(() => screen.evaluate((element) => element.scrollTop), { timeout: 10_000 })
    .toBeGreaterThan(20);
  await page.getByRole('button', { name: 'توقف' }).click();
  await page.getByLabel('آینه‌ای').check();
  await expect(screen).toHaveAttribute('style', /scaleX\(-1\)/u);
  await expectNoAxeViolations(page);
});
