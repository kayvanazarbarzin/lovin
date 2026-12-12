// T-528 in a real browser against real Keycloak and the calendar + marketing API: with
// `feature.content.smart_publish` on, the calendar's scheduler hint shows Telegram's best time
// (Wednesday 08:00 Tehran, where three past posts had a 12 % engagement rate) with its evidence;
// switching to Bale, which has one post, shows the organisation's default times and why; axe finds
// nothing on either.
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { calendarRoutes, contentRoutes, marketingRoutes } from '@lavin/api';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import { breakGlassSubject, signIn, startValkey, startWeb, stopWeb } from './support/web-stack.ts';

disableRyukOnWindows();
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
const unit = randomUUID();
const accounts = { telegram: randomUUID(), bale: randomUUID() };

test.describe.configure({ mode: 'serial' });

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function seedPeople(tenant: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  const owner = await one(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'breakglass', 'breakglass', 'local') RETURNING id`,
    [tenant, await breakGlassSubject(realm)],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, 'tenant', NULL FROM auth.role WHERE tenant_id IS NULL AND key = 'super_admin'`,
    [tenant, owner],
  );
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.content.smart_publish', $1, 'prod', 'true', 1, 'active', $2)`,
    [tenant, owner],
  );
  return owner;
}

/** An approved one-version draft of the unit's brand. */
async function approvedDraft(tenant: string, owner: string) {
  const brand = await one('SELECT id FROM cntn.brand WHERE business_unit_id = $1', [unit]);
  const draft = await one(
    `INSERT INTO cntn.draft (tenant_id, business_unit_id, brand_id, format, title, owner_id)
     VALUES ($1, $2, $3, 'caption', 'پست', $4) RETURNING id`,
    [tenant, unit, brand, owner],
  );
  await pool.query(
    `INSERT INTO cntn.draft_version (draft_id, number, tenant_id, body, created_by)
     VALUES ($1, 1, $2, '{"blocks": []}', $3)`,
    [draft, tenant, owner],
  );
  const review = await one(
    `INSERT INTO cntn.review (tenant_id, draft_id, version_number, status, submitted_by)
     VALUES ($1, $2, 1, 'approved', $3) RETURNING id`,
    [tenant, draft, owner],
  );
  return { draft, review };
}

/** A published post on `account` at Tehran-local Wednesday 08:00, `weeks` weeks ago. */
async function post(input: { tenant: string; owner: string; account: string; weeks: number }) {
  const { tenant, owner } = input;
  const { draft, review } = await approvedDraft(tenant, owner);
  const at = await one(
    `SELECT ((today - make_interval(days => ((extract(dow FROM today)::int - 3 + 7) % 7) + 7 * $1)
               + interval '8 hours') AT TIME ZONE 'Asia/Tehran')::text AS id
       FROM (SELECT date_trunc('day', now() AT TIME ZONE 'Asia/Tehran') AS today) t`,
    [input.weeks],
  );
  const publication = await one(
    `INSERT INTO cntn.publication (tenant_id, business_unit_id, review_id, draft_id, version_number,
       account_id, chat_id, status, method, provider_ref, requested_by, publish_at)
     VALUES ($1, $2, $3, $4, 1, $5, '@lavin', 'published', 'native', 'msg', $6, $7) RETURNING id`,
    [tenant, unit, review, draft, input.account, owner, at],
  );
  for (const [metric, value] of [
    ['impressions', 1000],
    ['clicks', 120],
  ] as const)
    await pool.query(
      `INSERT INTO mktg.content_metric (tenant_id, business_unit_id, publication_id, draft_id,
         account_id, chat_id, published_at, metric, value, source, fetched_at)
       VALUES ($1, $2, $3, $4, $5, '@lavin', $6, $7, $8, 'channel_api', now())`,
      [tenant, unit, publication, draft, input.account, at, metric, value],
    );
}

async function seedPosts(tenant: string, owner: string) {
  await pool.query(
    "INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'لاوین')",
    [tenant, unit],
  );
  for (const [provider, id] of Object.entries(accounts))
    await pool.query(
      `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, status)
       VALUES ($1, $2, $3, $4, $3, 'active')`,
      [id, tenant, provider, randomUUID()],
    );
  for (const weeks of [1, 2, 3]) await post({ tenant, owner, account: accounts.telegram, weeks });
  await post({ tenant, owner, account: accounts.bale, weeks: 1 });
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
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    contentRoutes({ pool, audit }),
    marketingRoutes({ pool, audit, webUrl: base }),
    calendarRoutes({ pool, audit }),
  ]);
  await syncDefinitions(pool, CATALOG);
  const owner = await seedPeople(realm.secrets.tenantId);
  await seedPosts(realm.secrets.tenantId, owner);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'publish' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), realm?.stop(), valkey?.container.stop()]);
});

async function expectNoAxeViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((entry) => entry.id)).toEqual([]);
}

test('the scheduler hint shows the best time with evidence, then the defaults; axe 0', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/calendar?view=week&date=1405-12-01&hint=telegram`, realm);
  await page.waitForLoadState('networkidle');
  const hint = page.getByRole('region', { name: 'بهترین زمان انتشار' });
  const first = hint.getByRole('listitem').first();
  await expect(first).toContainText('چهارشنبه');
  await expect(first).toContainText('۰۸:۰۰');
  await expect(first).toContainText('نرخ تعامل ۱۲٪ از ۳ انتشار');
  await expectNoAxeViolations(page);

  await hint.getByRole('link', { name: 'بله' }).click();
  await page.waitForURL(/hint=bale/u);
  const thin = page.getByRole('region', { name: 'بهترین زمان انتشار' });
  await expect(thin.getByRole('note')).toContainText('دادهٔ کافی نیست');
  await expect(thin.getByRole('listitem')).toHaveCount(3);
  await expect(thin.getByRole('listitem').first()).toContainText('زمان پیش‌فرض سازمان');
  await expectNoAxeViolations(page);
});
