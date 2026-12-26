// T-321 in a real browser: a visitor opens a lead form's public page `/f/<code>`. The page is
// Persian and right-to-left, shows the approved version of the campaign's landing draft (not the
// newer unapproved one), keeps a block's own direction, and asks for the form's fields with the
// consent box unticked. Submitting reaches the API through the server action (this test API has
// no CRM, so the page reports the failure). The printed short link `/l/<code>` answers 302 to the
// target and counts the click. axe finds no serious or critical violation.
// Public pages never touch the BFF session, so no Keycloak or Valkey is started.
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { marketingRoutes } from '@lavin/api';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort } from '@lavin/test-kit';
import { expect, test } from '@playwright/test';
import pg from 'pg';
import type { RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import { LOST, loseNextAction } from './support/lost-actions.ts';
import {
  goto,
  holdScripts,
  startWeb,
  stopWeb,
  untilHydrated,
  type WebInput,
} from './support/web-stack.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const FORM_CODE = 'Lnd0Form42';
const LINK_CODE = 'Lnk0Abc1';
const TARGET = 'https://shop.example.ir/nowruz?utm_source=bale';
let pool: pg.Pool;
let stopBackend: () => Promise<void>;
let web: ChildProcess;
let base: string;

test.describe.configure({ mode: 'serial' });

async function insertId(sql: string, values: unknown[]) {
  return String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);
}

const block = (type: string, text: string, dir = 'auto') => ({ type, dir, text, asset_id: null });

/** A campaign of a new unit with a touchpoint and its short link. */
async function seedCampaign() {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'lp', 'فرود')", [tenant]);
  const unit = await insertId(
    "INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, 'بازاریابی') RETURNING id",
    [tenant],
  );
  const owner = await insertId(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'marketer', 'بازاریاب', 'local') RETURNING id`,
    [tenant, randomUUID()],
  );
  const period = ['2026-01-01T00:00:00Z', '2028-01-01T00:00:00Z'];
  const workspace = await insertId(
    `INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, owner_id, starts_at, ends_at)
     VALUES ($1, $2, 'نوروز', $3, $4, $5) RETURNING id`,
    [tenant, unit, owner, ...period],
  );
  const campaign = await insertId(
    `INSERT INTO mktg.campaign (tenant_id, business_unit_id, workspace_id, owner_id, name,
                                starts_at, ends_at)
     VALUES ($1, $2, $3, $4, 'فروش نوروز', $5, $6) RETURNING id`,
    [tenant, unit, workspace, owner, ...period],
  );
  const touchpoint = await insertId(
    `INSERT INTO mktg.touchpoint (tenant_id, business_unit_id, campaign_id, channel)
     VALUES ($1, $2, $3, 'bale') RETURNING id`,
    [tenant, unit, campaign],
  );
  await pool.query(
    `INSERT INTO mktg.short_link (tenant_id, business_unit_id, campaign_id, touchpoint_id, code,
                                  target_url, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [tenant, unit, campaign, touchpoint, LINK_CODE, TARGET, owner],
  );
  return { unit, owner, campaign };
}

/** A landing draft (version 1 approved, version 2 not) and an active form around it. */
async function seedForm(input: Awaited<ReturnType<typeof seedCampaign>>) {
  const { unit, owner, campaign } = input;
  const brand = await insertId(
    "INSERT INTO cntn.brand (tenant_id, business_unit_id, name) VALUES ($1, $2, 'برند') RETURNING id",
    [tenant, unit],
  );
  const draft = await insertId(
    `INSERT INTO cntn.draft (tenant_id, business_unit_id, brand_id, format, title, owner_id,
                             current_version)
     VALUES ($1, $2, $3, 'landing', 'جشنوارهٔ نوروز', $4, 2) RETURNING id`,
    [tenant, unit, brand, owner],
  );
  const version = `INSERT INTO cntn.draft_version (draft_id, number, tenant_id, body, created_by)
                   VALUES ($1, $2, $3, $4, $5)`;
  const approved = [
    block('heading', 'تخفیف ویژهٔ بهار'),
    block('paragraph', 'تا پایان فروردین برای همهٔ محصولات.'),
    block('quote', 'Free shipping in Tehran', 'ltr'),
  ];
  await pool.query(version, [draft, 1, tenant, { blocks: approved }, owner]);
  await pool.query(version, [draft, 2, tenant, { blocks: [block('heading', 'پیش‌نویس')] }, owner]);
  await pool.query(
    `INSERT INTO cntn.review (tenant_id, draft_id, version_number, status, submitted_by)
     VALUES ($1, $2, 1, 'approved', $3)`,
    [tenant, draft, owner],
  );
  const fields = [
    { name: 'full_name', required: true },
    { name: 'phone', required: false },
  ];
  await pool.query(
    `INSERT INTO mktg.lead_form (tenant_id, business_unit_id, campaign_id, code, title, fields,
                                 consent_text, landing_draft_id, created_by)
     VALUES ($1, $2, $3, $4, 'ثبت‌نام', $5, 'با دریافت پیامک تبلیغاتی موافقم.', $6, $7)`,
    [tenant, unit, campaign, FORM_CODE, JSON.stringify(fields), draft, owner],
  );
}

test.beforeAll(async () => {
  test.setTimeout(600_000);
  const port = await freePort();
  base = `http://localhost:${port}`;
  const database = await startDatabase();
  pool = new pg.Pool({ ...database.app, max: 4 });
  await syncDefinitions(pool, CATALOG);
  await seedForm(await seedCampaign());
  // No sign-in here: the token verifier is never asked, so its issuer needs no server.
  const api = await startApi(pool, 'http://127.0.0.1:9', (audit) => [
    marketingRoutes({ pool, audit, webUrl: base }),
  ]);
  stopBackend = async () => {
    await api.app.close();
    await pool.end();
    await database.container.stop();
  };
  // The BFF's OIDC and Valkey settings are read only for signed-in pages.
  const unused = {
    realm: { keycloakUrl: 'http://127.0.0.1:9', secrets: { webClientSecret: 'unused' } },
    cache: { host: '127.0.0.1', port: 9, password: 'unused' },
  } as unknown as Pick<WebInput, 'realm' | 'cache'> & { realm: RealmStack };
  web = await startWeb({ port, base, ...unused, apiUrl: api.url, name: 'landing' });
});

test.afterAll(async () => {
  stopWeb(web);
  await stopBackend?.();
});

test('the landing page is Persian, right-to-left and shows only the approved version', async ({
  page,
}) => {
  await goto(page, `${base}/f/${FORM_CODE}`);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fa');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('جشنوارهٔ نوروز');
  await expect(page.getByRole('heading', { name: 'تخفیف ویژهٔ بهار' })).toBeVisible();
  await expect(page.getByText('پیش‌نویس')).toHaveCount(0);
  await expect(page.getByText('Free shipping in Tehran')).toHaveAttribute('dir', 'ltr');
  await expect(page.getByLabel('نام و نام خانوادگی')).toHaveAttribute('required', '');
  await expect(page.getByLabel('شمارهٔ تلفن (اختیاری)')).toBeVisible();
  await expect(page.getByLabel('با دریافت پیامک تبلیغاتی موافقم.')).not.toBeChecked();
  // The title is streamed with the page metadata; axe reports `document-title` until it arrives.
  await expect(page).toHaveTitle(/\S/u);
  const results = await new AxeBuilder({ page }).analyze();
  const severe = results.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''));
  expect(severe.map((v) => v.id)).toEqual([]);
});

test('submitting goes through the server action to the API', async ({ page }) => {
  await goto(page, `${base}/f/${FORM_CODE}?utm_source=Bale`);
  await page.getByLabel('نام و نام خانوادگی').fill('مهمان آزمون');
  await expect(async () => {
    await page.getByRole('button', { name: 'ارسال' }).click();
    await expect(page.getByText('ارسال انجام نشد. دوباره تلاش کنید.')).toBeVisible({
      timeout: 5_000,
    });
  }).toPass({ timeout: 60_000 });
});

test('a form lost on the way says so, keeps the answers and is sent on the next try', async ({
  page,
}) => {
  await goto(page, `${base}/f/${FORM_CODE}`);
  const name = page.getByLabel('نام و نام خانوادگی');
  const submit = page.getByRole('button', { name: 'ارسال' });
  await untilHydrated(submit);
  await name.fill('مهمان آزمون');
  await loseNextAction(page);
  await submit.click();
  await expect(page.getByText(LOST)).toBeVisible();
  await expect(name).toHaveValue('مهمان آزمون');
  await submit.click();
  await expect(page.getByText('ارسال انجام نشد. دوباره تلاش کنید.')).toBeVisible();
  await expect(name).toHaveValue('مهمان آزمون');
});

test('submitting before the page is ready still reaches the API', async ({ page }) => {
  await holdScripts(page);
  await goto(page, `${base}/f/${FORM_CODE}`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('نام و نام خانوادگی').fill('مهمان آزمون');
  await page.getByRole('button', { name: 'ارسال' }).click();
  await expect(page.getByText('ارسال انجام نشد. دوباره تلاش کنید.')).toBeVisible();
});

test('a printed short link redirects to its target and counts one click', async ({ request }) => {
  const response = await request.get(`${base}/l/${LINK_CODE}`, { maxRedirects: 0 });
  expect(response.status()).toBe(302);
  expect(response.headers()['location']).toBe(TARGET);
  const clicks = await pool.query('SELECT is_bot FROM mktg.link_click');
  expect(clicks.rows).toHaveLength(1);
  const unknown = await request.get(`${base}/l/Zz99Zz99`, { maxRedirects: 0 });
  expect(unknown.status()).toBe(404);
  const missing = await request.get(`${base}/f/AAAAAAAAAA`);
  expect(missing.status()).toBe(404);
});
