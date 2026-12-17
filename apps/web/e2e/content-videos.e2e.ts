// T-556 in a real browser against real Keycloak, the content API and SeaweedFS, with
// `feature.content.video_edit` on and render minutes set: a content creator starts a 9:16 project,
// builds two clips with a crossfade and a text card (times typed in Persian digits), saves it,
// previews it — the player plays the 360p result — and renders it, and the final video appears in
// the asset library. A sales agent of the unit sees the project read-only. axe finds nothing.
// The worker's media loop (`runMediaJob`) runs here for real; only the sandboxed FFmpeg is stood in
// for by a runner that answers every job with a real 360×640 VP9 WebM (fixtures/; the real
// compose is covered by the worker's video-compose integration test).
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { contentRoutes, runMediaJob, type MediaRunDeps } from '@lavin/api';
import { objectStore } from '@lavin/files';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort, startSeaweed } from '@lavin/test-kit';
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
const FIXTURE = join(import.meta.dirname, 'fixtures', 'preview-360x640.webm');
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let seaweed: Awaited<ReturnType<typeof startSeaweed>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let tenant: string;
let jobsDir: string;
let stopWorker: () => Promise<void>;
const unit = randomUUID();
const editor: RealmUser = { username: 'video1', password: randomBytes(12).toString('hex') };
const viewer: RealmUser = { username: 'video2', password: randomBytes(12).toString('hex') };
const clips: Record<'one' | 'two', string> = { one: '', two: '' };

test.describe.configure({ mode: 'serial' });

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function person(subject: string, username: string, role: string) {
  const id = await one(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source,
       business_unit_id) VALUES ($1, $2, $3, $3, 'local', $4) RETURNING id`,
    [tenant, subject, username, unit],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'business_unit', $3 FROM auth.role
      WHERE tenant_id IS NULL AND key = $4`,
    [tenant, id, unit, role],
  );
  return id;
}

/** A video asset of the unit whose file is in the object store. */
async function clip(store: ReturnType<typeof objectStore>, owner: string, title: string) {
  const key = `${tenant}/assets/${randomUUID()}`;
  await store.put(key, Buffer.from('source clip'), 'video/webm');
  const asset = await one(
    `INSERT INTO cntn.asset (tenant_id, business_unit_id, kind, title, owner_id)
     VALUES ($1, $2, 'video', $3, $4) RETURNING id`,
    [tenant, unit, title, owner],
  );
  await pool.query(
    `INSERT INTO cntn.asset_version (tenant_id, asset_id, number, object_key, file_name, file_type,
       media_type, size_bytes, width, height, scan_status, created_by)
     VALUES ($1, $2, 1, $3, 'clip.webm', 'webm', 'video/webm', 11, 1080, 1920, 'clean', $4)`,
    [tenant, asset, key, owner],
  );
  return asset;
}

async function seed(store: ReturnType<typeof objectStore>, subjects: string[]) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  const owner = await person(String(subjects[0]), editor.username, 'content_creator');
  await person(String(subjects[1]), viewer.username, 'sales_agent');
  await pool.query(
    "INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'برند ویدئو')",
    [tenant, unit],
  );
  const limits = {
    max_seconds: 600,
    max_tracks: 8,
    max_resolution: 1080,
    monthly_render_minutes: 60,
  };
  for (const [key, value] of [
    ['feature.content.video_edit', true],
    ['content.video_limits', limits],
  ] as const)
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
       VALUES ($1, $2, 'prod', $3, 1, 'active', $4)`,
      [key, tenant, JSON.stringify(value), owner],
    );
  clips.one = await clip(store, owner, 'کلیپ یک');
  clips.two = await clip(store, owner, 'کلیپ دو');
}

/** Stands in for the FFmpeg sandbox: answers each handed-over job with the 360×640 fixture. */
async function answerJobs() {
  for (const name of await readdir(jobsDir)) {
    const dir = join(jobsDir, name);
    if (!existsSync(join(dir, 'job.json')) || existsSync(join(dir, 'result.json'))) continue;
    await copyFile(FIXTURE, join(dir, 'out.webm'));
    const output = { file: 'out.webm', bytes: 2783, duration: 1.008, width: 360, height: 640 };
    await writeFile(
      join(dir, 'result.tmp'),
      JSON.stringify({ ok: true, input: {}, outputs: [output] }),
    );
    await rename(join(dir, 'result.tmp'), join(dir, 'result.json'));
  }
}

/** The worker's media loop and the stand-in runner, until stopped. */
function startWorker(deps: MediaRunDeps) {
  let running = true;
  const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const loop = async (step: () => Promise<unknown>) => {
    while (running)
      await step()
        .catch(() => delay(1_000))
        .then(() => delay(200));
  };
  const loops = [loop(() => runMediaJob(deps)), loop(answerJobs)];
  return async () => {
    running = false;
    await Promise.all(loops);
  };
}

test.beforeAll(async () => {
  test.setTimeout(900_000);
  const port = await freePort();
  base = `http://localhost:${port}`;
  [realm, valkey, database, seaweed] = await Promise.all([
    startRealmStack({ LAVIN_WEB_URL: base }),
    startValkey(),
    startDatabase(),
    startSeaweed(),
  ]);
  const store = objectStore({ ...seaweed, bucket: 'lavin-files' });
  await store.ensureBucket();
  pool = new pg.Pool({ ...database.app, max: 6 });
  tenant = realm.secrets.tenantId;
  await syncDefinitions(pool, CATALOG);
  const subjects = [await createRealmUser(realm, editor), await createRealmUser(realm, viewer)];
  await seed(store, subjects);
  jobsDir = await mkdtemp(join(tmpdir(), 'lavin-video-e2e-'));
  // A text card needs an overlay PNG; the stand-in runner never reads it.
  const coverOverlay = async () => ({ png: Buffer.from('card'), boxes: [] });
  stopWorker = startWorker({
    pool,
    store,
    jobsDir,
    resultTimeoutMs: 60_000,
    pollMs: 200,
    coverOverlay,
  });
  const files = { store, clamd: null };
  api = await startApi(pool, realm.keycloakUrl, (audit) => [contentRoutes({ pool, audit, files })]);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'videos' });
});

test.afterAll(async () => {
  stopWeb(web);
  await stopWorker?.();
  await api?.app.close();
  await pool?.end();
  await rm(jobsDir, { recursive: true, force: true }).catch(() => undefined);
  await Promise.all([
    realm?.stop(),
    valkey?.container.stop(),
    database?.container.stop(),
    seaweed?.stop(),
  ]);
});

const hydrated = (page: Page) => page.waitForLoadState('networkidle');

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

/** Two clips (the second crossfades in) on track 1 and a text card on track 2. */
async function buildTimeline(page: Page) {
  await page.getByRole('button', { name: 'افزودن لایهٔ تصویری' }).click();
  const clipsTrack = page.getByRole('region', { name: 'لایهٔ ۱ — تصویری' });
  await clipsTrack.getByRole('button', { name: 'افزودن کلیپ' }).click();
  await clipsTrack.getByRole('button', { name: 'افزودن کلیپ' }).click();
  const first = clipsTrack.getByRole('group', { name: 'آیتم ۱: کلیپ' });
  await first.getByLabel('منبع').selectOption({ label: 'کلیپ یک' });
  await first.getByLabel('تا ثانیهٔ').fill('۳');
  const second = clipsTrack.getByRole('group', { name: 'آیتم ۲: کلیپ' });
  await second.getByLabel('منبع').selectOption({ label: 'کلیپ دو' });
  await second.getByLabel('از ثانیهٔ').fill('۱۰');
  await second.getByLabel('تا ثانیهٔ').fill('۱۲');
  await second.getByLabel('محو شدن در آیتم قبلی').check();
  await page.getByRole('button', { name: 'افزودن لایهٔ تصویری' }).click();
  const cardTrack = page.getByRole('region', { name: 'لایهٔ ۲ — تصویری' });
  await cardTrack.getByRole('button', { name: 'افزودن کارت متن' }).click();
  const card = cardTrack.getByRole('group', { name: 'آیتم ۱: کارت متن' });
  await card.getByLabel('متن کارت').fill('سلام لاوین');
  await card.getByLabel('شروع (ثانیه)').fill('۰٫۵');
  await card.getByLabel('مدت (ثانیه)').fill('۲');
}

async function render(page: Page, button: string, row: RegExp) {
  await page.getByRole('button', { name: button }).click();
  const renders = page.getByRole('list', { name: 'ساخت ویدئو' });
  await expect(renders.getByRole('listitem').filter({ hasText: row })).toHaveCount(1, {
    timeout: 60_000,
  });
}

const clipOf = (asset: string, start: number, range: [number, number], crossfade: number) => ({
  ...{ type: 'clip', asset_id: asset, version: 1, start, in: range[0], out: range[1] },
  ...{ crossfade, muted: false },
});

async function expectSavedTimeline() {
  const { rows } = await pool.query<{ timeline: { tracks: { items: object[] }[] } }>(
    'SELECT timeline FROM cntn.video_project WHERE tenant_id = $1',
    [tenant],
  );
  const card = { type: 'text', text: 'سلام لاوین', color: '#FFFFFF', role: 'card', start: 0.5 };
  expect(rows[0]?.timeline.tracks.map((track) => track.items)).toEqual([
    [clipOf(clips.one, 0, [0, 3], 0), clipOf(clips.two, 2.5, [10, 12], 0.5)],
    [{ ...card, duration: 2, crossfade: 0 }],
  ]);
}

async function createProject(page: Page) {
  const form = page.getByRole('form', { name: 'پروژهٔ تازه' });
  await form.getByLabel('عنوان').fill('ویدئوی معرفی');
  await form.getByRole('button', { name: 'پروژهٔ تازه' }).click();
  await page.waitForURL(/\/content\/videos\/[0-9a-f-]{36}$/u);
  await hydrated(page);
}

/** The preview plays at 360×640 in the page; the final video gets a library link. */
async function previewAndRender(page: Page) {
  await render(page, 'پیش‌نمایش', /پیش‌نمایش — آماده/u);
  const player = page.getByRole('figure').filter({ hasText: 'پخش پیش‌نمایش' }).locator('video');
  const size = () =>
    player.evaluate((video: HTMLVideoElement) => [video.videoWidth, video.videoHeight]);
  await expect.poll(size, { timeout: 30_000 }).toEqual([360, 640]);
  await render(page, 'ساخت نهایی', /ساخت نهایی — آماده/u);
  await expectNoAxeViolations(page);
}

test('an editor builds a project, previews it at 360p and renders it into the library', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/content/videos`, realm, editor);
  await hydrated(page);
  await expect(page.getByRole('heading', { name: 'ویرایشگر ویدئو' })).toBeVisible();
  await expectNoAxeViolations(page);
  await createProject(page);
  await buildTimeline(page);
  await page.getByRole('button', { name: 'ذخیره' }).click();
  await expect(page.getByRole('status').first()).toHaveText('ذخیره شد.');
  await expectSavedTimeline();
  await expectNoAxeViolations(page);
  await previewAndRender(page);
  await page.getByRole('link', { name: 'در کتابخانهٔ دارایی‌ها' }).click();
  await hydrated(page);
  await expect(page.getByRole('cell', { name: 'ویدئوی معرفی', exact: true })).toBeVisible();
});

test('a sales agent of the unit sees the project read-only', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, `${base}/content/videos`, realm, viewer);
  await hydrated(page);
  await expect(page.getByRole('form', { name: 'پروژهٔ تازه' })).toHaveCount(0);
  await page.getByRole('link', { name: 'ویدئوی معرفی' }).click();
  await page.waitForURL(/\/content\/videos\/[0-9a-f-]{36}$/u);
  await hydrated(page);
  await expect(page.getByText('فقط خواندنی: مجوز ویرایش این پروژه را ندارید.')).toBeVisible();
  await expect(page.getByLabel('عنوان')).toBeDisabled();
  await expect(page.getByLabel('متن کارت')).toHaveValue('سلام لاوین');
  for (const name of ['ذخیره', 'پیش‌نمایش', 'ساخت نهایی'])
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'ساخت ویدئو' }).getByRole('listitem')).toHaveCount(2);
  await expectNoAxeViolations(page);
});
