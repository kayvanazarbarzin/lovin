// T-314 in a real browser against real Keycloak, the content API and SeaweedFS: two images are
// uploaded with tags through the BFF relay, the tag filter keeps only the matching one with its
// aspect ratio, and axe finds nothing on /content/assets.
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { contentRoutes } from '@lavin/api';
import { objectStore } from '@lavin/files';
import { disableRyukOnWindows, freePort, startSeaweed } from '@lavin/test-kit';
import { expect, test, type Locator, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import { breakGlassSubject, signIn, startValkey, startWeb, stopWeb } from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let seaweed: Awaited<ReturnType<typeof startSeaweed>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
const unit = randomUUID();

test.describe.configure({ mode: 'serial' });

/** Tenant, one unit with its brand, break-glass as super_admin. */
async function seed(tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  await pool.query(
    "INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'برند لاوین')",
    [tenant, unit],
  );
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local') RETURNING id`,
    [tenant, await breakGlassSubject(realm)],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'super_admin'`,
    [tenant, rows[0]?.id],
  );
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
  pool = new pg.Pool({ ...database.app, max: 4 });
  const files = { store, clamd: null };
  api = await startApi(pool, realm.keycloakUrl, (audit) => [contentRoutes({ pool, audit, files })]);
  await seed(realm.secrets.tenantId);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'asset' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([
    database?.container.stop(),
    realm?.stop(),
    valkey?.container.stop(),
    seaweed?.stop(),
  ]);
});

const hydrated = (page: Page) => page.waitForLoadState('networkidle');
async function enter(field: Locator, text: string) {
  await field.fill('');
  await field.fill(text);
}

function png(width: number, height: number) {
  const body = Buffer.alloc(33);
  Buffer.from('\x89PNG\r\n\x1a\n', 'latin1').copy(body);
  body.write('IHDR', 12, 'latin1');
  body.writeUInt32BE(width, 16);
  body.writeUInt32BE(height, 20);
  return body;
}

async function expectNoAxeViolations(page: Page) {
  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

/** Upload is enabled only once React holds the input, so input lost before hydration is redone. */
async function upload(
  page: Page,
  input: { name: string; title: string; tags: string; size: [number, number] },
) {
  const form = page.getByRole('form', { name: 'بارگذاری دارایی' });
  const submit = form.getByRole('button', { name: 'بارگذاری دارایی' });
  await expect(async () => {
    await form.getByLabel('فایل', { exact: true }).setInputFiles({
      name: input.name,
      mimeType: 'image/png',
      buffer: png(...input.size),
    });
    await enter(form.getByLabel('عنوان'), input.title);
    await enter(form.getByLabel('برچسب‌ها (با ویرگول جدا کنید)'), input.tags);
    await expect(submit).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 120_000 });
  await submit.click();
  await expect(form.getByRole('status')).toHaveText('دارایی بارگذاری شد.');
}

test('assets: upload two images with tags, filter by tag, axe 0', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/content/assets`, realm);
  await hydrated(page);
  await expect(page.getByText('دارایی‌ای با این فیلتر پیدا نشد.')).toBeVisible();
  await expectNoAxeViolations(page);

  await upload(page, {
    name: 'story.png',
    title: 'استوری نوروز',
    tags: 'نوروز، استوری',
    size: [1080, 1920],
  });
  await expect(page.getByTestId('asset-row')).toHaveCount(1);
  await hydrated(page);
  await upload(page, { name: 'post.png', title: 'پست پاییز', tags: 'پاییز', size: [1080, 1080] });
  await expect(page.getByTestId('asset-row')).toHaveCount(2);

  const filter = page.getByRole('form', { name: 'فیلتر دارایی‌ها' });
  await enter(filter.getByLabel('برچسب', { exact: true }), 'نوروز');
  await filter.getByRole('button', { name: 'اعمال فیلتر' }).click();
  await expect(page).toHaveURL(/tag=/u);
  const rows = page.getByTestId('asset-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('استوری نوروز');
  await expect(rows.first()).toContainText('۹:۱۶');
  await expect(rows.first().getByTestId('asset-tags')).toHaveText('نوروز، استوری');
  await expectNoAxeViolations(page);

  const { rows: stored } = await pool.query(
    `SELECT a.title, v.width, v.height FROM cntn.asset a
       JOIN cntn.asset_version v ON v.asset_id = a.id ORDER BY a.created_at`,
  );
  expect(stored).toEqual([
    { title: 'استوری نوروز', width: 1080, height: 1920 },
    { title: 'پست پاییز', width: 1080, height: 1080 },
  ]);
});
