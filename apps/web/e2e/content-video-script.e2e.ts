// T-557 in a real browser against real Keycloak and the content API, with
// `feature.content.video_edit` on: a content creator opens a video script draft (a heading and two
// paragraphs, saved by a person), picks the 16:9 frame, makes a video from it and lands in the
// editor of a project whose text items are two cards and two subtitles. axe finds nothing on the
// draft page or the editor.
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { contentRoutes } from '@lavin/api';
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
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let seaweed: Awaited<ReturnType<typeof startSeaweed>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let draft: string;
const editor: RealmUser = { username: 'script1', password: randomBytes(12).toString('hex') };

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

/** The tenant's unit, the creator, the flag and the creator's video script draft. */
async function seed(tenant: string, subject: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  const unit = await one(
    "INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, 'واحد') RETURNING id",
    [tenant],
  );
  const owner = await one(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source,
       business_unit_id) VALUES ($1, $2, $3, $3, 'local', $4) RETURNING id`,
    [tenant, subject, editor.username, unit],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'business_unit', $3 FROM auth.role
      WHERE tenant_id IS NULL AND key = 'content_creator'`,
    [tenant, owner, unit],
  );
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.content.video_edit', $1, 'prod', 'true', 1, 'active', $2)`,
    [tenant, owner],
  );
  await seedDraft({ tenant, unit, owner });
}

/** A brand of the unit and the creator's video script: a heading and two paragraphs. */
async function seedDraft(input: { tenant: string; unit: string; owner: string }) {
  const { tenant, unit, owner } = input;
  const brand = await one(
    `INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'برند')
     RETURNING id`,
    [tenant, unit],
  );
  draft = await one(
    `INSERT INTO cntn.draft (tenant_id, business_unit_id, brand_id, format, title, owner_id)
     VALUES ($1, $2, $3, 'video_script', 'اسکریپت پاییز', $4) RETURNING id`,
    [tenant, unit, brand, owner],
  );
  const texts = [
    ['heading', 'پیشنهاد پاییز'],
    ['paragraph', 'سه پیشنهاد تازه داریم.'],
    ['paragraph', 'همین امروز سر بزنید.'],
  ];
  const blocks = texts.map(([type, text]) => ({ type, text, dir: 'auto', asset_id: null }));
  await pool.query(
    `INSERT INTO cntn.draft_version (draft_id, number, tenant_id, body, created_by)
     VALUES ($1, 1, $2, $3, $4)`,
    [draft, tenant, { blocks }, owner],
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
  pool = new pg.Pool({ ...database.app, max: 6 });
  await syncDefinitions(pool, CATALOG);
  await seed(realm.secrets.tenantId, await createRealmUser(realm, editor));
  const files = { store, clamd: null };
  api = await startApi(pool, realm.keycloakUrl, (audit) => [contentRoutes({ pool, audit, files })]);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'script' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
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

test('an editor makes a project from a video script and lands in its editor', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/content/drafts/${draft}`, realm, editor);
  await hydrated(page);
  await expectNoAxeViolations(page);
  await page.getByLabel('قاب').selectOption('16:9');
  await page.getByRole('button', { name: 'ساخت ویدئو از این اسکریپت' }).click();
  await page.waitForURL(/\/content\/videos\/[0-9a-f-]{36}$/u);
  await hydrated(page);
  const roles = page.getByLabel('نوع متن');
  await expect(roles).toHaveCount(4);
  await expect(roles.first()).toHaveValue('card');
  await expect(roles.last()).toHaveValue('subtitle');
  await expect(page.getByLabel('قاب')).toHaveValue('16:9');
  await expectNoAxeViolations(page);
});
