// T-525 in a real browser against real Keycloak and the eval / AI API, with
// `feature.eval.production` on: an AI admin opens the quality dashboard and sees the telegram
// cohort drifting (recent samples judged 50 against a baseline of 100), quality by cohort and model
// tokens per day and team. axe finds nothing.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { aiRoutes, evalRoutes } from '@lavin/api';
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
const team = randomUUID();
const admin: RealmUser = { username: 'aiadmin1', password: randomBytes(12).toString('hex') };

test.describe.configure({ mode: 'serial' });

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function seedPeople(subject: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  await pool.query(
    "INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $3, 'پشتیبانی')",
    [tenant, team, unit],
  );
  const id = await one(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source,
       business_unit_id) VALUES ($1, $2, $3, 'مدیر هوش مصنوعی', 'local', $4) RETURNING id`,
    [tenant, subject, admin.username, unit],
  );
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type)
     SELECT $1, 'user', $2, id, 'tenant' FROM auth.role WHERE tenant_id IS NULL AND key = 'ai_admin'`,
    [tenant, id],
  );
  for (const [key, value] of [
    ['feature.eval.production', true],
    ['eval.quality_drift', { threshold: 0.1, window_days: 7, baseline_days: 28, min_samples: 2 }],
  ] as const)
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
       VALUES ($1, $2, 'prod', $3, 1, 'active', $4)`,
      [key, tenant, JSON.stringify(value), id],
    );
  return id;
}

async function seedRun(owner: string) {
  const suite = await one(
    `INSERT INTO eval.suite (tenant_id, key, name, business_unit_id, owner_id, current_version)
     VALUES ($1, 'production', 'نمونه‌های واقعی', $2, $3, 1) RETURNING id`,
    [tenant, unit, owner],
  );
  const version = await one(
    `INSERT INTO eval.suite_version (tenant_id, suite_id, number, source, case_count, created_by)
     VALUES ($1, $2, 1, 'production', 4, $3) RETURNING id`,
    [tenant, suite, owner],
  );
  const rubric = await one(
    `INSERT INTO eval.rubric_version (tenant_id, suite_id, number, rubric, created_by)
     VALUES ($1, $2, 1, '{}', $3) RETURNING id`,
    [tenant, suite, owner],
  );
  const run = await one(
    `INSERT INTO eval.run (tenant_id, suite_id, suite_version_id, rubric_version_id, target, status,
       started_by) VALUES ($1, $2, $3, $4, '{"adapter":"fixture","answers":{}}', 'completed', $5)
     RETURNING id`,
    [tenant, suite, version, rubric, owner],
  );
  return { version, run };
}

async function seedSamples(owner: string) {
  const { version, run } = await seedRun(owner);
  await pool.query(
    `WITH sample AS (
       INSERT INTO eval.production_sample (tenant_id, trace_id, purpose, channel, team_id,
         model_version, question, answer, answered_at, run_id)
       SELECT $1, gen_random_uuid(), 'ai.reply', 'telegram', $4, 'qwen:test', 'پرسش', 'پاسخ',
              now() - make_interval(days => CASE WHEN g <= 2 THEN 10 ELSE 1 END), $3
         FROM generate_series(1, 4) AS g
       RETURNING id, answered_at),
     item AS (
       INSERT INTO eval.test_case (tenant_id, suite_version_id, ordinal, key, category, turns,
         expected)
       SELECT $1, $2, row_number() OVER (ORDER BY id), id::text, 'ai.reply',
              '[{"role":"user","content":"پرسش"}]', 'پاسخ'
         FROM sample
       RETURNING id, key, ordinal)
     INSERT INTO eval.run_item (tenant_id, run_id, case_id, ordinal, status, outcome, score)
     SELECT $1, $3, item.id, item.ordinal, 'done', 'pass',
            CASE WHEN sample.answered_at < now() - interval '7 days' THEN 1 ELSE 0.5 END
       FROM item JOIN sample ON sample.id::text = item.key`,
    [tenant, version, run, team],
  );
  await pool.query(
    `INSERT INTO aiml.response_trace (tenant_id, correlation_id, model_version, purpose, channel,
       team_id, input_tokens, output_tokens)
     SELECT $1, gen_random_uuid(), 'qwen:test', 'ai.reply', 'telegram', $2, 120, 30
       FROM generate_series(1, 3)`,
    [tenant, team],
  );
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
  await seedSamples(await seedPeople(await createRealmUser(realm, admin)));
  const unused = () => Promise.reject(new Error('not used in this test'));
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    evalRoutes({ pool, audit }),
    aiRoutes({ pool, audit, activationGate: unused, startEvalRun: unused }),
  ]);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'quality' });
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

test('an AI admin sees drift, quality by cohort and token usage', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/eval/quality`, realm, admin);
  await hydrated(page);
  await expect(
    page.getByRole('heading', { name: 'کیفیت پاسخ‌های واقعی هوش مصنوعی' }),
  ).toBeVisible();
  const drift = page.getByRole('table', { name: 'افت کیفیت نسبت به دورهٔ پایه' });
  const row = drift.getByRole('row', { name: /تلگرام/u });
  await expect(row).toContainText('افت کیفیت');
  await expect(row).toContainText('۵۰');
  const cohorts = page.getByRole('table', { name: /کیفیت به تفکیک کانال/u });
  await expect(cohorts).toContainText('qwen:test');
  await expect(cohorts).toContainText('پشتیبانی');
  const tokens = page.getByRole('table', { name: /مصرف توکن مدل‌ها/u });
  await expect(tokens.getByRole('row', { name: /پشتیبانی/u })).toContainText('۳۶۰');
  await expectNoAxeViolations(page);
});
