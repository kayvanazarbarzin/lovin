// T-522 in a real browser against real Keycloak and the CTI API, with `feature.cti.transcription`
// on: a support supervisor (the matrix role: cti.recording.view on their team) opens the review
// queue, opens the redacted transcript of a team member's call, corrects a segment that names a
// phone number and saves version 2 — stored redacted and reviewed. With `feature.cti.call_analysis`
// (T-523) the page shows the call's AI analysis; the complaint suggestion becomes a case only when
// the supervisor presses "open a complaint case". axe finds nothing on the queue or the review page.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { ctiRoutes } from '@lavin/api';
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
let transcript: string;
const unit = randomUUID();
const team = randomUUID();
const supervisor: RealmUser = { username: 'sup2', password: randomBytes(12).toString('hex') };

test.describe.configure({ mode: 'serial' });

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function person(subject: string, name: string) {
  const id = await one(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source,
       business_unit_id) VALUES ($1, $2, $3, $3, 'local', $4) RETURNING id`,
    [tenant, subject, name, unit],
  );
  await pool.query('INSERT INTO orgs.team_member (team_id, user_id) VALUES ($1, $2)', [team, id]);
  return id;
}

/** A finished call of `agent` with its recording and a speech-to-text transcript waiting review. */
async function seedTranscript(agent: string) {
  const connection = await one(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port) VALUES ($1, 'PBX', 'pbx.internal', 5038)
     RETURNING id`,
    [tenant],
  );
  const call = await one(
    `INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, queue, agent_user_id,
       started_at, ended_at) VALUES ($1, $2, 'done-1', 'inbound', 'support', $3,
       now() - interval '10 minutes', now() - interval '5 minutes') RETURNING id`,
    [tenant, connection, agent],
  );
  const recording = await one(
    `INSERT INTO call.recording (tenant_id, call_id, storage, locator, retain_until)
     VALUES ($1, $2, 'pbx', 'done-1.wav', now() + interval '180 days') RETURNING id`,
    [tenant, call],
  );
  transcript = await one(
    `INSERT INTO call.transcript (tenant_id, recording_id, call_id, status, current_version, ai)
     VALUES ($1, $2, $3, 'review', 1, '{"model_version":"stt-test@1"}') RETURNING id`,
    [tenant, recording, call],
  );
  const segments = [
    { start: 0, end: 3.5, text: 'سلام، شماره کارتم [#] است', confidence: 0.9 },
    { start: 3.5, end: 7, text: 'لطفا پیگیری کنید', confidence: 0.86 },
  ];
  await pool.query(
    `INSERT INTO call.transcript_version (tenant_id, transcript_id, number, segments, origin,
       redactions) VALUES ($1, $2, 1, $3, 'stt', 1)`,
    [tenant, transcript, JSON.stringify(segments)],
  );
  // What the worker stores after the local model read the text (T-523): a complaint suggestion.
  await pool.query(
    `INSERT INTO call.analysis (tenant_id, transcript_id, call_id, status, transcript_version,
       summary, sentiment, complaint, ai)
     VALUES ($1, $2, $3, 'done', 1, 'مشتری پیگیری مشکل کارت را می‌خواهد.', 'negative', true,
       '{"model_version":"llm-test@1","prompt_version":1}')`,
    [tenant, transcript, call],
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
  await pool.query(
    "INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $3, 'پشتیبانی')",
    [tenant, team, unit],
  );
  const supervisorId = await person(subject, supervisor.username);
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type)
     SELECT $1, 'user', $2, id, 'tenant' FROM auth.role
      WHERE tenant_id IS NULL AND key = 'support_supervisor'`,
    [tenant, supervisorId],
  );
  for (const key of ['feature.cti.transcription', 'feature.cti.call_analysis'])
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
       VALUES ($1, $2, 'prod', 'true', 1, 'active', $3)`,
      [key, tenant, supervisorId],
    );
  await seedTranscript(await person(randomUUID(), 'agent2'));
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
  await seed(await createRealmUser(realm, supervisor));
  api = await startApi(pool, realm.keycloakUrl, (audit) => [ctiRoutes({ pool, audit })]);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'calltext' });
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

test('a supervisor corrects a call transcript, saved redacted and reviewed', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/cti/transcripts`, realm, supervisor);
  await hydrated(page);
  await expect(page.getByRole('heading', { name: 'بازبینی متن تماس‌ها' })).toBeVisible();
  const table = page.getByRole('table');
  await expect(table).toContainText('در انتظار بازبینی');
  await expect(table).toContainText('support');
  await expectNoAxeViolations(page);
  await table.getByRole('link').click();
  // The first visit compiles the transcript page under `next dev` (far over 5 s on a CI runner).
  await expect(page).toHaveURL(new RegExp(`/cti/transcripts/${transcript}$`, 'u'), {
    timeout: 60_000,
  });
  await expect(page.getByRole('heading', { name: 'متن تماس', exact: true })).toBeVisible();
  await hydrated(page);
  await expect(page.getByRole('note').filter({ hasText: '[#]' })).toBeVisible();
  const form = page.getByRole('form', { name: 'ویرایش متن گفتار' });
  await expect(form.getByTestId('transcript-segment')).toHaveCount(2);
  await expectNoAxeViolations(page);
  await form.getByLabel('متن بخش ۲').fill('لطفا با ۰۹۱۲۳۴۵۶۷۸۹ تماس بگیرید');
  await form.getByRole('button', { name: 'ذخیرهٔ نسخهٔ تازه' }).click();
  await expect(form.getByRole('status')).toContainText('نسخهٔ ۲ ذخیره شد.');
  // The saved version replaces the form's text (redacted) and the notice stays.
  await expect(form.getByLabel('متن بخش ۲')).toHaveValue('لطفا با [#] تماس بگیرید');
  await expect(form.getByRole('status')).toContainText('نسخهٔ ۲ ذخیره شد.');
  const { rows } = await pool.query<{ origin: string; text: string; status: string }>(
    `SELECT v.origin, v.segments -> 1 ->> 'text' AS text, t.status FROM call.transcript t
       JOIN call.transcript_version v ON v.transcript_id = t.id AND v.number = t.current_version
      WHERE t.id = $1`,
    [transcript],
  );
  expect(rows).toEqual([{ origin: 'person', text: 'لطفا با [#] تماس بگیرید', status: 'reviewed' }]);
  await expectNoAxeViolations(page);
});

test('a supervisor opens a complaint case from the call analysis, never the model alone', async ({
  page,
}) => {
  test.setTimeout(300_000);
  expect((await pool.query('SELECT 1 FROM care.ticket')).rowCount).toBe(0);
  await signIn(page, `${base}/cti/transcripts/${transcript}`, realm, supervisor);
  await hydrated(page);
  const panel = page.getByRole('region', { name: 'تحلیل تماس با هوش مصنوعی' });
  await expect(panel).toContainText('مشتری پیگیری مشکل کارت را می‌خواهد.');
  await expect(panel).toContainText('منفی');
  const open = panel.getByRole('button', { name: 'باز کردن پروندهٔ شکایت' });
  await open.click();
  await expect(panel.getByRole('status')).toContainText('پروندهٔ شکایت باز شد.');
  await expect(open).toHaveCount(0);
  const { rows } = await pool.query<{ decision: string; source: string }>(
    'SELECT a.decision, t.source FROM call.analysis a JOIN care.ticket t ON t.id = a.case_id',
  );
  expect(rows).toEqual([{ decision: 'case_opened', source: 'phone' }]);
  await expectNoAxeViolations(page);
});
