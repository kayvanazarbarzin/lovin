// T-543 in a real browser against real Keycloak, the meetings API and SeaweedFS, with
// `feature.meetings.recording` on: Jibri's finished session folder is taken in by the worker job
// (sealed into the object store), a sales manager (the matrix role: meeting.recording.view on
// their team) sees the recording in the list and downloads it through the web app's relay route —
// the same bytes Jibri wrote, and the download is audited. axe finds nothing on the list.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { collectMeetingRecordings, meetingRecordingRoutes } from '@lavin/api';
import { objectStore, type ObjectStore } from '@lavin/files';
import { CATALOG, kekFromBytes, syncDefinitions } from '@lavin/settings';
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
let store: ObjectStore;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let tenant: string;
let directory: string;
const kek = kekFromBytes(randomBytes(32));
const unit = randomUUID();
const team = randomUUID();
const video = randomBytes(256 * 1024 + 7);
const manager: RealmUser = { username: 'manager3', password: randomBytes(12).toString('hex') };

test.describe.configure({ mode: 'serial' });

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

async function seed(subject: string) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'e2e', 'آزمون')", [
    tenant,
  ]);
  await pool.query("INSERT INTO orgs.business_unit (tenant_id, id, name) VALUES ($1, $2, 'واحد')", [
    tenant,
    unit,
  ]);
  await pool.query(
    "INSERT INTO orgs.team (tenant_id, id, business_unit_id, name) VALUES ($1, $2, $3, 'فروش')",
    [tenant, team, unit],
  );
  const managerId = await one(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source,
       business_unit_id) VALUES ($1, $2, $3, $3, 'local', $4) RETURNING id`,
    [tenant, subject, manager.username, unit],
  );
  await pool.query('INSERT INTO orgs.team_member (team_id, user_id) VALUES ($1, $2)', [
    team,
    managerId,
  ]);
  await pool.query(
    `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type)
     SELECT $1, 'user', $2, id, 'tenant' FROM auth.role
      WHERE tenant_id IS NULL AND key = 'sales_manager'`,
    [tenant, managerId],
  );
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.meetings.recording', $1, 'prod', 'true', 1, 'active', $2)`,
    [tenant, managerId],
  );
  return managerId;
}

/** A team meeting, and the folder Jibri leaves for it once its finalize script has run. */
async function recordMeeting(managerId: string) {
  const room = randomBytes(16).toString('hex');
  await pool.query(
    `INSERT INTO meet.meeting (tenant_id, room_name, title, related_type, related_id, team_id,
       created_by, starts_at, ends_at)
     VALUES ($1, $2, 'جلسهٔ معرفی محصول', 'lead', $3, $4, $5, now() - interval '1 hour', now())`,
    [tenant, room, randomUUID(), team, managerId],
  );
  const session = join(directory, 'session-1');
  await mkdir(session);
  await writeFile(join(session, `${room}_2026-12-13-10-00-00.mp4`), video);
  await writeFile(join(session, 'lavin-finalized'), '');
  await collectMeetingRecordings({ pool, store, kek, directory });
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
  store = objectStore({ ...seaweed, bucket: 'lavin-files' });
  await store.ensureBucket();
  directory = await mkdtemp(join(tmpdir(), 'lavin-jibri-'));
  pool = new pg.Pool({ ...database.app, max: 4 });
  tenant = realm.secrets.tenantId;
  await syncDefinitions(pool, CATALOG);
  await recordMeeting(await seed(await createRealmUser(realm, manager)));
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    meetingRecordingRoutes({ pool, audit, kek, store }),
  ]);
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'meetrec' });
});

test.afterAll(async () => {
  stopWeb(web);
  await api?.app.close();
  await pool?.end();
  if (directory) await rm(directory, { recursive: true, force: true });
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

test('a sales manager lists and downloads a meeting recording, audited', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, `${base}/meetings/recordings`, realm, manager);
  await hydrated(page);
  await expect(page.getByRole('heading', { name: 'ضبط جلسه‌های آنلاین' })).toBeVisible();
  const table = page.getByRole('table', { name: 'ضبط جلسه‌ها' });
  await expect(table).toContainText('جلسهٔ معرفی محصول');
  await expect(table.getByRole('row')).toHaveCount(2);
  await expectNoAxeViolations(page);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    table.getByRole('link', { name: 'دانلود' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^meeting-recording-[0-9a-f-]{36}\.mp4$/u);
  const saved = await download.path();
  expect((await readFile(saved)).equals(video)).toBe(true);
  const { rows } = await pool.query<{ action: string }>(
    "SELECT action FROM logs.audit_event WHERE action = 'meeting.recording.read'",
  );
  expect(rows).toHaveLength(1);
});
