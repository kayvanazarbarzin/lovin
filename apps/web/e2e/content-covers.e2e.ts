// T-519 in a real browser against real Keycloak and the content API, with `feature.content.media`
// on: a content creator picks an image of the library and the brand template, writes a title in a
// colour outside the approved palette and queues a cover at every size; the brand check flags the
// colour and one cover job waits for the media worker. axe finds nothing on the editor.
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
const creator: RealmUser = { username: 'cover1', password: randomBytes(12).toString('hex') };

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

/** A brand with an approved white-and-orange palette and its post template. */
async function seedBrand(writer: string, approver: string) {
  const brand = await one(
    "INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'برند') RETURNING id",
    [tenant, unit],
  );
  const colours = [
    { hex: '#FFFFFF', name: 'سفید' },
    { hex: '#F97316', name: 'نارنجی' },
  ];
  await pool.query(
    `INSERT INTO cntn.brand_core_version (tenant_id, business_unit_id, brand_id, number, sections,
       status, created_by, approved_by, approved_at)
     VALUES ($1, $2, $3, 1, $4, 'approved', $5, $6, now())`,
    [tenant, unit, brand, { colours, logo_asset_id: null }, writer, approver],
  );
  const template = await one(
    `INSERT INTO cntn.template (tenant_id, business_unit_id, brand_id, kind, name)
     VALUES ($1, $2, $3, 'post', 'قالب جلد') RETURNING id`,
    [tenant, unit, brand],
  );
  const layout = {
    background: '#F97316',
    text_color: '#ffffff',
    accent: '#f97316',
    font_size: 48,
    align: 'start',
  };
  await pool.query(
    `INSERT INTO cntn.template_version (template_id, number, tenant_id, layout, created_by)
     VALUES ($1, 1, $2, $3, $4)`,
    [template, tenant, layout, writer],
  );
}

async function seedImage(owner: string) {
  const asset = await one(
    `INSERT INTO cntn.asset (tenant_id, business_unit_id, kind, title, owner_id)
     VALUES ($1, $2, 'image', 'عکس محصول', $3) RETURNING id`,
    [tenant, unit, owner],
  );
  await pool.query(
    `INSERT INTO cntn.asset_version (tenant_id, asset_id, number, object_key, file_name, file_type,
       media_type, size_bytes, width, height, scan_status, created_by)
     VALUES ($1, $2, 1, $3, 'product.png', 'png', 'image/png', 2048, 1600, 1200, 'clean', $4)`,
    [tenant, asset, `${tenant}/assets/${randomUUID()}`, owner],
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
  const writer = await person(subject, creator.username, 'content_creator');
  const approver = await person(randomUUID(), 'approver', 'brand_approver');
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.content.media', $1, 'prod', 'true', 1, 'active', $2)`,
    [tenant, writer],
  );
  await seedBrand(writer, approver);
  await seedImage(writer);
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
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'covers' });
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

test('a cover with an off-palette title is queued and flagged by the brand check', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/content/covers`, realm, creator);
  await hydrated(page);
  await expect(page.getByRole('heading', { name: 'سازندهٔ جلد و تصویر بندانگشتی' })).toBeVisible();
  const form = page.getByRole('form', { name: 'ساخت جلد' });
  await expect(form.getByLabel('پس‌زمینه')).toContainText('عکس محصول');
  await expect(form.getByLabel('قالب')).toContainText('قالب جلد');
  await expectNoAxeViolations(page);
  await form.getByLabel('عنوان', { exact: true }).fill('حراج زمستانه');
  await form.getByLabel('رنگ عنوان').fill('#ff00ff');
  await form.getByRole('button', { name: 'ساخت جلد' }).click();
  const checks = page.getByRole('region', { name: 'بررسی برند' });
  await expect(checks).toContainText('رنگ بیرون از پالت برند', { timeout: 30_000 });
  await expect(checks).toContainText('#ff00ff');
  const { rows } = await pool.query<{ kind: string; status: string; params: { sizes: unknown[] } }>(
    'SELECT kind, status, params FROM cntn.media_job WHERE tenant_id = $1',
    [tenant],
  );
  expect(rows.map((row) => [row.kind, row.status, row.params.sizes.length])).toEqual([
    ['cover', 'queued', 4],
  ]);
  await expectNoAxeViolations(page);
});
