// @integration — T-543 meeting recordings on a migrated database with the real permission matrix
// and real SeaweedFS. Jibri's finished session folders (marked by its finalize script) are copied
// into the object store sealed, with the tenant's retention, an audit row each, and then deleted;
// unfinished folders wait, a folder of an unknown room is set aside. The list and the file follow
// the meeting's scope for meeting.recording.view: the file streams back decrypted and every read
// is audited; another team's or tenant's id is the same audited 404. Retention removes the stored
// copy and keeps an audit row. Everything is 404 while feature.meetings.recording is off.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAccess } from '@lavin/authz';
import { objectStore, type ObjectStore } from '@lavin/files';
import { isFeatureEnabled, kekFromBytes } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  startSeaweed,
  type StartedSeaweed,
  type TestPerson,
} from '@lavin/test-kit';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import {
  collectMeetingRecordings,
  meetingRecordingRoutes,
  purgeExpiredMeetingRecordings,
} from './modules/meetings/index.ts';
import { seedTeams, setting } from './test-support/call-transcripts.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
const kek = kekFromBytes(randomBytes(32));
const tenant = randomUUID();
const otherTenant = randomUUID();
let pool: pg.Pool;
let store: ObjectStore;
let seaweed: StartedSeaweed;
let directory: string;
let app: Awaited<ReturnType<typeof buildApp>>;
let close: () => Promise<void>;
type Role = 'salesManager' | 'supportSupervisor' | 'admin' | 'agent' | 'stranger';
let people: Record<Role, TestPerson>;
const rooms = { sales: '', support: '', other: '' };
const videos = { sales: randomBytes(3 * 1024 * 1024 + 11), support: randomBytes(4096) };

async function meeting(input: { tenant: string; team: string | null; by: string }) {
  const room = randomBytes(16).toString('hex');
  await pool.query(
    `INSERT INTO meet.meeting (tenant_id, room_name, title, related_type, related_id, team_id,
       created_by, starts_at, ends_at)
     VALUES ($1, $2, 'جلسهٔ معرفی', 'lead', $3, $4, $5, now() - interval '1 hour', now())`,
    [input.tenant, room, randomUUID(), input.team, input.by],
  );
  return room;
}

async function seedPeople(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  for (const id of [tenant, otherTenant])
    await pool.query('INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $2, $2)', [id, id]);
  const teams = await seedTeams(pool, tenant);
  const person = (role: string, team?: string, tenantId = tenant) =>
    createPerson(pool, issuer, { tenantId, role, ...(team ? { teams: [team] } : {}) });
  people = {
    salesManager: await person('sales_manager', teams.sales),
    supportSupervisor: await person('support_supervisor', teams.support),
    admin: await person('super_admin'),
    agent: await person('sales_agent', teams.sales),
    stranger: await person('super_admin', undefined, otherTenant),
  };
  rooms.sales = await meeting({ tenant, team: teams.sales, by: people.agent.id });
  rooms.support = await meeting({ tenant, team: teams.support, by: people.supportSupervisor.id });
  rooms.other = await meeting({ tenant: otherTenant, team: null, by: people.stranger.id });
}

beforeAll(async () => {
  const started = await startMigratedDatabase(6);
  pool = started.pool;
  seaweed = await startSeaweed();
  store = objectStore({ ...seaweed, bucket: 'lavin' });
  await store.ensureBucket();
  directory = await mkdtemp(join(tmpdir(), 'jibri-'));
  const issuer = await createTestIssuer();
  await seedPeople(issuer);
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    features: { enabled: (tenantId, key) => isFeatureEnabled(pool, tenantId, key) },
    modules: [meetingRecordingRoutes({ pool, audit, kek, store })],
  });
  close = async () => {
    await app.close();
    await pool.end();
    await rm(directory, { recursive: true, force: true });
    await Promise.all([started.database.container.stop(), seaweed.stop()]);
  };
}, 300_000);

afterAll(async () => {
  await close?.();
});

/** A Jibri session folder; `finished` = its finalize script ran. */
async function session(name: string, input: { room: string; bytes: Buffer; finished: boolean }) {
  const folder = join(directory, name);
  await mkdir(folder, { recursive: true });
  const file = join(folder, `${input.room}_2026-12-13-10-00-00.mp4`);
  await writeFile(file, input.bytes);
  const finishedAt = new Date(Date.now() - 60_000);
  await utimes(file, finishedAt, finishedAt);
  await writeFile(join(folder, 'metadata.json'), JSON.stringify({ meeting_url: input.room }));
  if (input.finished) await writeFile(join(folder, 'lavin-finalized'), '');
}

const deps = () => ({ pool, store, kek, directory });
const get = (who: TestPerson, url: string) =>
  app.inject({ method: 'GET', url: `/api/v1${url}`, headers: who.headers });
const idOf = async (room: string) =>
  (
    await pool.query<{ id: string }>(
      `SELECT r.id FROM meet.recording r JOIN meet.meeting m ON m.id = r.meeting_id
        WHERE m.room_name = $1`,
      [room],
    )
  ).rows[0]?.id ?? '';
const audits = async (action: string, entity: string) =>
  (
    await pool.query<{ outcome: string }>(
      'SELECT outcome FROM logs.audit_event WHERE action = $1 AND entity_id = $2',
      [action, entity],
    )
  ).rows.map((row) => row.outcome);

describe('T-543 meeting recordings', () => {
  it('stores finished Jibri folders sealed and deletes them; others wait or are set aside', async () => {
    await session('s-sales', { room: rooms.sales, bytes: videos.sales, finished: true });
    await session('s-support', { room: rooms.support, bytes: videos.support, finished: true });
    await session('s-other', { room: rooms.other, bytes: randomBytes(100), finished: true });
    await session('s-running', { room: rooms.sales, bytes: randomBytes(100), finished: false });
    const unknown = randomBytes(16).toString('hex');
    await session('s-unknown', { room: unknown, bytes: randomBytes(100), finished: true });
    await setting(pool, tenant, 'meet.recording_retention_days', 30);

    await collectMeetingRecordings(deps());
    expect((await readdir(directory)).sort()).toEqual(['s-running', 's-unknown']);
    expect(await readdir(join(directory, 's-unknown'))).toContain('lavin-unmatched');
    const { rows } = await pool.query<{
      id: string;
      tenant_id: string;
      locator: string;
      size_bytes: string;
      sha256: string;
      days: number;
    }>(
      `SELECT r.id, r.tenant_id, r.locator, r.size_bytes, r.sha256,
              round(extract(epoch FROM r.retain_until - r.recorded_at) / 86400)::int AS days
         FROM meet.recording r JOIN meet.meeting m ON m.id = r.meeting_id
        WHERE m.room_name = $1`,
      [rooms.sales],
    );
    const sales = rows[0];
    if (!sales) throw new Error('the sales recording was not stored');
    expect(Number(sales.size_bytes)).toBe(videos.sales.length);
    expect(sales.sha256).toBe(createHash('sha256').update(videos.sales).digest('hex'));
    expect(sales.days).toBe(30);
    expect(sales.locator).toBe(`${tenant}/meet/recordings/${sales.id}`);
    const sealed = await store.get(sales.locator);
    expect(sealed.includes(videos.sales.subarray(0, 256))).toBe(false);
    expect(await audits('meeting.recording.stored', sales.id)).toEqual(['success']);
    // The other tenant keeps the default retention.
    const other = await pool.query<{ days: number }>(
      `SELECT round(extract(epoch FROM retain_until - recorded_at) / 86400)::int AS days
         FROM meet.recording WHERE tenant_id = $1`,
      [otherTenant],
    );
    expect(other.rows).toEqual([{ days: 90 }]);
  });

  it('does not store a file twice when its folder could not be deleted', async () => {
    await session('s-sales', { room: rooms.sales, bytes: videos.sales, finished: true });
    await collectMeetingRecordings(deps());
    const { rows } = await pool.query('SELECT 1 FROM meet.recording WHERE source LIKE $1', [
      's-sales/%',
    ]);
    expect(rows).toHaveLength(1);
    expect(await readdir(directory)).not.toContain('s-sales');
  });

  it('sets aside a folder with an MP4 it cannot place instead of deleting it', async () => {
    const odd = join(directory, 's-odd');
    await mkdir(odd);
    await writeFile(join(odd, 'Recording 1.mp4'), randomBytes(100));
    await writeFile(join(odd, 'lavin-finalized'), '');
    await collectMeetingRecordings(deps());
    const kept = ['Recording 1.mp4', 'lavin-finalized', 'lavin-unmatched'];
    expect((await readdir(odd)).sort()).toEqual(kept);
  });

  // Windows needs extra rights to make links; CI (Linux) runs this.
  it.skipIf(process.platform === 'win32')('never follows a link in a Jibri folder', async () => {
    const outside = join(directory, 'outside.txt');
    await writeFile(outside, 'keep');
    const room = randomBytes(16).toString('hex');
    await session('s-marker', { room, bytes: randomBytes(10), finished: true });
    await symlink(outside, join(directory, 's-marker', 'lavin-unmatched'));
    const linked = join(directory, 's-linked');
    await mkdir(linked);
    await symlink(outside, join(linked, `${rooms.sales}_2026-12-13-11-00-00.mp4`));
    await writeFile(join(linked, 'lavin-finalized'), '');
    await collectMeetingRecordings(deps());
    expect(await readFile(outside, 'utf8')).toBe('keep');
    expect(await readdir(linked)).toContain('lavin-unmatched');
    const { rows } = await pool.query('SELECT 1 FROM meet.recording WHERE source LIKE $1', [
      's-linked/%',
    ]);
    expect(rows).toHaveLength(0);
  });

  it('is 404 while feature.meetings.recording is off', async () => {
    expect((await get(people.admin, '/meetings/recordings')).statusCode).toBe(404);
    await setting(pool, tenant, 'feature.meetings.recording', true);
    expect((await get(people.admin, '/meetings/recordings')).statusCode).toBe(200);
  });

  it('lists recordings in the meeting scope only, newest first, page by page', async () => {
    const ids = { sales: await idOf(rooms.sales), support: await idOf(rooms.support) };
    const listed = async (who: TestPerson, query = '') =>
      (await get(who, `/meetings/recordings${query}`)).json<{
        items: { id: string; meeting_title: string; size_bytes: number }[];
        next_cursor: string | null;
      }>();
    expect((await listed(people.salesManager)).items.map((item) => item.id)).toEqual([ids.sales]);
    expect((await listed(people.supportSupervisor)).items.map((item) => item.id)).toEqual([
      ids.support,
    ]);
    const all = await listed(people.admin);
    expect(all.items.map((item) => item.id).sort()).toEqual([ids.sales, ids.support].sort());
    expect(all.items[0]).toMatchObject({ meeting_title: 'جلسهٔ معرفی' });
    const first = await listed(people.admin, '?limit=1');
    expect(first.items).toHaveLength(1);
    const next = `?limit=1&cursor=${encodeURIComponent(first.next_cursor ?? '')}`;
    const second = await listed(people.admin, next);
    expect([first.items[0]?.id, second.items[0]?.id].sort()).toEqual(
      all.items.map((i) => i.id).sort(),
    );
    expect(second.next_cursor).toBeNull();
    const meetingId = (
      await pool.query<{ id: string }>('SELECT id FROM meet.meeting WHERE room_name = $1', [
        rooms.support,
      ])
    ).rows[0]?.id;
    const filtered = await listed(people.admin, `?meeting_id=${meetingId}`);
    expect(filtered.items.map((item) => item.id)).toEqual([ids.support]);
    expect((await get(people.agent, '/meetings/recordings')).statusCode).toBe(403);
    expect((await get(people.admin, '/meetings/recordings?cursor=bad')).statusCode).toBe(400);
  });

  it('streams the decrypted MP4 to a permitted caller and audits it; others get 404', async () => {
    const id = await idOf(rooms.sales);
    const file = await get(people.salesManager, `/meetings/recordings/${id}/file`);
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toBe('video/mp4');
    expect(file.headers['content-disposition']).toBe(
      `attachment; filename="meeting-recording-${id}.mp4"`,
    );
    expect(file.rawPayload.equals(videos.sales)).toBe(true);
    expect(await audits('meeting.recording.read', id)).toEqual(['success']);
    const support = await idOf(rooms.support);
    expect(
      (await get(people.salesManager, `/meetings/recordings/${support}/file`)).statusCode,
    ).toBe(404);
    expect(await audits('meeting.recording.view', support)).toEqual(['denied']);
    const foreign = (
      await pool.query<{ id: string }>('SELECT id FROM meet.recording WHERE tenant_id = $1', [
        otherTenant,
      ])
    ).rows[0]?.id;
    expect((await get(people.admin, `/meetings/recordings/${foreign}/file`)).statusCode).toBe(404);
    expect((await get(people.agent, `/meetings/recordings/${id}/file`)).statusCode).toBe(403);
  });

  it('retention removes the stored copy, keeps the row and audits it', async () => {
    const id = await idOf(rooms.sales);
    const { rows } = await pool.query<{ locator: string }>(
      `UPDATE meet.recording SET retain_until = now() - interval '1 minute' WHERE id = $1
       RETURNING locator`,
      [id],
    );
    expect(await purgeExpiredMeetingRecordings({ pool, store })).toBe(false);
    await expect(store.get(rows[0]?.locator ?? '')).rejects.toThrow();
    const kept = await pool.query(
      'SELECT 1 FROM meet.recording WHERE id = $1 AND deleted_at IS NOT NULL',
      [id],
    );
    expect(kept.rowCount).toBe(1);
    expect(await audits('meeting.recording.deleted', id)).toEqual(['success']);
    expect((await get(people.salesManager, `/meetings/recordings/${id}/file`)).statusCode).toBe(
      404,
    );
    const listed = (await get(people.admin, '/meetings/recordings')).json<{
      items: { id: string }[];
    }>();
    expect(listed.items.map((item) => item.id)).not.toContain(id);
  });
});
