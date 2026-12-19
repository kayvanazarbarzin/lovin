// T-571 in a real browser against real Keycloak, the CTI and support APIs and SeaweedFS (a WAV
// sealed with the KEK, as the gateway stores it): a support supervisor (cti.recording.view on their
// team) plays the recording of a team member's case — the browser decodes the file, the API audits
// one link issued and used — and has no download; a recording still on the PBX says it is not ready;
// the transcript page plays the same recording; a support agent without the permission sees only
// the id and the BFF route refuses them. axe finds nothing on the case or transcript page.
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { ctiRoutes, supportRoutes } from '@lavin/api';
import { objectStore, sealFile, type ObjectStore } from '@lavin/files';
import { CATALOG, kekFromBytes, syncDefinitions } from '@lavin/settings';
import { disableRyukOnWindows, freePort, startSeaweed } from '@lavin/test-kit';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { startApi, startDatabase } from './support/api-stack.ts';
import { addPerson, seedOrganization, type Organization } from './support/crm-stack.ts';
import {
  createRealmUser,
  signIn,
  startValkey,
  startWeb,
  stopWeb,
  type RealmUser,
} from './support/web-stack.ts';

disableRyukOnWindows();
const kek = kekFromBytes(randomBytes(32));
let realm: RealmStack;
let database: Awaited<ReturnType<typeof startDatabase>>;
let seaweed: Awaited<ReturnType<typeof startSeaweed>>;
let store: ObjectStore;
let pool: pg.Pool;
let api: Awaited<ReturnType<typeof startApi>>;
let valkey: Awaited<ReturnType<typeof startValkey>>;
let web: ChildProcess;
let base: string;
let org: Organization;
const supervisor: RealmUser = { username: 'recsup1', password: randomBytes(12).toString('hex') };
const agent: RealmUser = { username: 'recagent1', password: randomBytes(12).toString('hex') };
const ids = { ready: randomUUID(), waiting: randomUUID(), transcript: randomUUID() };
const cases = { ready: randomUUID(), waiting: randomUUID() };

test.describe.configure({ mode: 'serial' });

/** Half a second of 8 kHz 16-bit mono silence: a file the browser can decode. */
function silentWav() {
  const data = 8000;
  const wav = Buffer.alloc(44 + data);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + data, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(data, 40);
  return wav;
}
const AUDIO = silentWav();

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

/** A finished call of `agentId` with recording `id`: sealed in the store, or still on the PBX. */
async function recording(id: string, agentId: string, where: 'store' | 'pbx') {
  const connection = await one(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port) VALUES ($1, $2, 'pbx.internal', 5038)
     RETURNING id`,
    [org.tenant, `PBX ${id.slice(0, 8)}`],
  );
  const call = await one(
    `INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, queue, agent_user_id,
       started_at, ended_at) VALUES ($1, $2, $3, 'inbound', 'support', $4,
       now() - interval '10 minutes', now() - interval '5 minutes') RETURNING id`,
    [org.tenant, connection, id, agentId],
  );
  const locator = `${org.tenant}/recordings/${id}`;
  const sealed = where === 'store' ? sealFile(kek, AUDIO, locator) : null;
  if (sealed) await store.put(locator, sealed.body, 'application/octet-stream');
  await pool.query(
    `INSERT INTO call.recording (id, tenant_id, call_id, storage, locator, retain_until, kek_id,
       wrapped_dek) VALUES ($1, $2, $3, $4, $5, now() + interval '180 days', $6, $7)`,
    [
      id,
      org.tenant,
      call,
      sealed ? 'object_store' : 'pbx',
      locator,
      sealed?.kekId ?? null,
      sealed?.wrappedKey ?? null,
    ],
  );
  return call;
}

/** A phone case of team A, assigned to `agentId`, that names the recording. */
async function addCase(id: string, title: string, input: { agentId: string; recordingId: string }) {
  await pool.query(
    `INSERT INTO care.ticket (id, tenant_id, title, source, status, assignee_id, team_id,
                              business_unit_id, severity, recording_id)
     VALUES ($1, $2, $3, 'phone', 'assigned', $4, $5, $6, 'high', $7)`,
    [id, org.tenant, title, input.agentId, org.teamA, org.unit, input.recordingId],
  );
}

async function seed() {
  org = await seedOrganization(pool, realm.secrets.tenantId);
  const person = async (user: RealmUser, role: string) =>
    addPerson(pool, org, {
      subject: await createRealmUser(realm, user),
      username: user.username,
      role,
      team: org.teamA,
    });
  const supervisorId = await person(supervisor, 'support_supervisor');
  const agentId = await person(agent, 'support_agent');
  const call = await recording(ids.ready, agentId, 'store');
  await recording(ids.waiting, agentId, 'pbx');
  await addCase(cases.ready, 'شکایت از قطع تماس', { agentId, recordingId: ids.ready });
  await addCase(cases.waiting, 'پیگیری بازپرداخت', { agentId, recordingId: ids.waiting });
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     VALUES ('feature.cti.transcription', $1, 'prod', 'true', 1, 'active', $2)`,
    [org.tenant, supervisorId],
  );
  await pool.query(
    `INSERT INTO call.transcript (id, tenant_id, recording_id, call_id, status, current_version, ai)
     VALUES ($1, $2, $3, $4, 'review', 1, '{"model_version":"stt-test@1"}')`,
    [ids.transcript, org.tenant, ids.ready, call],
  );
  await pool.query(
    `INSERT INTO call.transcript_version (tenant_id, transcript_id, number, segments, origin,
       redactions) VALUES ($1, $2, 1, $3, 'stt', 0)`,
    [
      org.tenant,
      ids.transcript,
      JSON.stringify([{ start: 0, end: 0.5, text: 'الو', confidence: 0.9 }]),
    ],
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
  store = objectStore({ ...seaweed, bucket: 'lavin-files' });
  await store.ensureBucket();
  pool = new pg.Pool({ ...database.app, max: 6 });
  await syncDefinitions(pool, CATALOG);
  api = await startApi(pool, realm.keycloakUrl, (audit) => [
    supportRoutes({ pool, audit }),
    ctiRoutes({ pool, audit, recordings: { kek, store } }),
  ]);
  await seed();
  web = await startWeb({ port, base, realm, cache: valkey, apiUrl: api.url, name: 'recording' });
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

const play = (page: Page) => page.getByRole('button', { name: 'پخش ضبط تماس' });
const loading = (page: Page) => page.getByRole('button', { name: 'در حال دریافت ضبط…' });
const player = (page: Page) =>
  page.getByLabel('ضبط تماس', { exact: true }).and(page.locator('audio'));

/** Opens a page and waits until it is hydrated (the player's button acts through React). */
async function open(page: Page, path: string, user: RealmUser) {
  await signIn(page, `${base}${path}`, realm, user);
  await page.waitForLoadState('networkidle');
}

/** Plays the recording and waits until the browser has decoded it; returns the bytes it holds. */
async function playAndDecode(page: Page) {
  // A click before hydration is lost: click until the button turns to loading (never again after,
  // which would spend a second one-time link). The first fetch compiles the BFF route under
  // `next dev`, which can take far longer than 5 s on a CI runner.
  await expect(async () => {
    if (await play(page).isVisible()) await play(page).click();
    await expect(loading(page).or(player(page))).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(player(page)).toBeVisible({ timeout: 60_000 });
  await expect
    .poll(() => player(page).evaluate((audio: HTMLAudioElement) => audio.duration || 0))
    .toBeGreaterThan(0.4);
  return player(page).evaluate(async (audio: HTMLAudioElement) => {
    return (await (await fetch(audio.src)).arrayBuffer()).byteLength;
  });
}

const linkAudit = async (recordingId: string) =>
  (
    await pool.query<{ action: string }>(
      `SELECT action FROM logs.audit_event
        WHERE entity_id = $1 AND action LIKE 'cti.recording.link_%' ORDER BY seq`,
      [recordingId],
    )
  ).rows.map((row) => row.action);

async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  const found = results.violations.map((entry) => ({
    id: entry.id,
    nodes: entry.nodes.map((node) => node.target.join(' ')),
  }));
  expect(found).toEqual([]);
}

test('a supervisor plays a case recording once, with no download', async ({ page }) => {
  test.setTimeout(300_000);
  await open(page, `/support/cases/${cases.ready}`, supervisor);
  expect(await playAndDecode(page)).toBe(AUDIO.length);
  expect(await linkAudit(ids.ready)).toEqual([
    'cti.recording.link_issued',
    'cti.recording.link_used',
  ]);
  await expect(page.getByRole('link', { name: 'دانلود ضبط' })).toHaveCount(0);
  const download = await page.request.get(`${base}/cti/recordings/${ids.ready}?download=1`);
  expect(download.status()).toBe(404);
  await expectNoAxeViolations(page);
});

test('a recording still on the PBX is not ready yet', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, `/support/cases/${cases.waiting}`, supervisor);
  await play(page).click();
  // Next.js's route announcer is an empty alert too.
  await expect(page.getByRole('alert').filter({ hasText: /\S/u })).toHaveText(
    'ضبط این تماس هنوز آماده نیست؛ کمی بعد دوباره امتحان کنید.',
  );
  await expect(player(page)).toHaveCount(0);
});

test('the transcript page plays the call it shows', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, `/cti/transcripts/${ids.transcript}`, supervisor);
  await expect(page.getByRole('heading', { level: 2, name: 'ضبط تماس' })).toBeVisible();
  expect(await playAndDecode(page)).toBe(AUDIO.length);
  await expectNoAxeViolations(page);
});

test('an agent without the permission sees only the id and gets nothing', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, `/support/cases/${cases.ready}`, agent);
  await expect(page.getByText(ids.ready)).toBeVisible();
  await expect(play(page)).toHaveCount(0);
  const response = await page.request.get(`${base}/cti/recordings/${ids.ready}`);
  expect(response.status()).toBe(404);
});
