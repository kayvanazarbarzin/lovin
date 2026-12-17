// @integration — T-555 video project renders with the real sandboxed runner image (services/
// media-worker: FFmpeg 7.1 LGPL, no network protocols, run with no network), a migrated DB and S3.
// A 3-track project — two clips with a 1 s crossfade, a text card drawn by the cover renderer and a
// JPEG still above them, music at −12 dB — composes to WebM whose length equals the timeline's (ffprobe in the runner, ±0.1 s)
// and whose frame is the preset's 9:16 at the tenant's resolution; the output is a new video asset
// of the project's unit that lists every source asset version and keeps the music's usage rights
// and licence expiry; a preview is 360p; a source deleted after queueing fails the render.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildApp,
  contentRoutes,
  createAuditStore,
  createTokenVerifier,
  runMediaJob,
} from '@lavin/api';
import { loadAccess } from '@lavin/authz';
import { objectStore, type ObjectStore } from '@lavin/files';
import { CATALOG, isFeatureEnabled, syncDefinitions } from '@lavin/settings';
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  startSeaweed,
  type StartedSeaweed,
  type TestPerson,
} from '@lavin/test-kit';
import pg from 'pg';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderCoverOverlay } from './content-cover.ts';
import { migratedDatabase } from './test-support/bpm.ts';
import { sampleVideo, seedAsset } from './test-support/media.ts';

disableRyukOnWindows();
const IMAGE = 'lavin-media-worker:test';
let db: Awaited<ReturnType<typeof migratedDatabase>>;
let seaweed: StartedSeaweed;
let runner: StartedTestContainer;
let pool: pg.Pool;
let store: ObjectStore;
let app: Awaited<ReturnType<typeof buildApp>>;
let jobsDir: string;
let writer: TestPerson;
const tenant = randomUUID();
const ids = { unit: '', clipA: '', clipB: '', music: '', photo: '' };
type Json = Record<string, unknown>;

const setting = (key: string, value: unknown) =>
  pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id, activated_at)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4, now())`,
    [key, tenant, JSON.stringify(value), writer.id],
  );

/** A file made by the runner image's FFmpeg from `args` (inputs and output options). */
async function made(name: string, args: string[]) {
  const run = await runner.exec(['ffmpeg', '-loglevel', 'error', ...args, '-y', `/jobs/${name}`]);
  if (run.exitCode !== 0) throw new Error(`${name}: ${run.output}`);
  return readFileSync(join(jobsDir, name));
}
/** 20 s of a 220 Hz tone as WebM Opus. */
const music = () =>
  made('music.weba', [
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=220:duration=20',
    '-c:a',
    'libopus',
    '-f',
    'webm',
  ]);
/** One 640×360 JPEG frame. */
const photo = () =>
  made('photo.jpeg', [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360',
    '-frames:v',
    '1',
    '-f',
    'image2',
  ]);

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'vc', 'ویدئو')", [tenant]);
  const { rows } = await pool.query<{ id: string }>(
    'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id',
    [tenant, 'الف'],
  );
  ids.unit = String(rows[0]?.id);
  writer = await createPerson(pool, issuer, {
    tenantId: tenant,
    role: 'content_creator',
    businessUnitId: ids.unit,
    scope: { type: 'business_unit', id: ids.unit },
  });
  await setting('feature.content.video_edit', true);
  const limits = {
    max_seconds: 600,
    max_tracks: 8,
    max_resolution: 480,
    monthly_render_minutes: 5,
  };
  await setting('content.video_limits', limits);
  const owner = { tenant, unit: ids.unit, owner: writer.id };
  const video = { body: await sampleVideo(runner, jobsDir), fileType: 'webm', media: 'video/webm' };
  ids.clipA = await seedAsset({ pool, store }, { ...owner, title: 'قطعهٔ یک' }, video);
  ids.clipB = await seedAsset({ pool, store }, { ...owner, title: 'قطعهٔ دو' }, video);
  const sound = {
    body: await music(),
    fileType: 'weba',
    media: 'audio/webm',
    kind: 'audio' as const,
  };
  ids.music = await seedAsset({ pool, store }, { ...owner, title: 'موسیقی' }, sound);
  await pool.query(
    `UPDATE cntn.asset SET usage_rights = 'مجوز یک‌ساله', licence_expires_at = '2031-01-01T00:00:00Z'
      WHERE id = $1`,
    [ids.music],
  );
  const still = {
    body: await photo(),
    fileType: 'jpeg',
    media: 'image/jpeg',
    kind: 'image' as const,
  };
  ids.photo = await seedAsset({ pool, store }, { ...owner, title: 'عکس' }, still);
}

beforeAll(async () => {
  jobsDir = mkdtempSync(join(tmpdir(), 'lavin-video-'));
  await GenericContainer.fromDockerfile(
    join(import.meta.dirname, '../../../services/media-worker'),
  ).build(IMAGE, { deleteOnExit: false });
  [db, seaweed, runner] = await Promise.all([
    migratedDatabase(),
    startSeaweed(),
    new GenericContainer(IMAGE)
      .withNetworkMode('none')
      .withUser('root')
      .withEnvironment({ MEDIA_WALL_SECONDS: '300' })
      .withBindMounts([{ source: jobsDir, target: '/jobs' }])
      .start(),
  ]);
  pool = new pg.Pool(db.app);
  store = objectStore({ ...seaweed, bucket: 'lavin-video' });
  await store.ensureBucket();
  const issuer = await createTestIssuer();
  await syncDefinitions(pool, CATALOG);
  await seed(issuer);
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => loadAccess(pool, principal) },
    features: { enabled: (tenantId, key) => isFeatureEnabled(pool, tenantId, key) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [contentRoutes({ pool, audit, files: { store, clamd: null } })],
  });
}, 1_800_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  // The runner writes as root into the bind mount; on Linux only it can delete those files.
  await runner?.exec(['find', '/jobs', '-mindepth', '1', '-delete']);
  await Promise.all([db?.container.stop(), seaweed?.stop(), runner?.stop()]);
  rmSync(jobsDir, { recursive: true, force: true });
});

async function call(method: 'GET' | 'POST', url: string, payload?: Json) {
  const reply = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: writer.headers,
    ...(payload ? { payload } : {}),
  });
  return { status: reply.statusCode, body: reply.json() as Json };
}

const clip = (id: string, start: number, range: [number, number], crossfade = 0) => ({
  ...{ type: 'clip', asset_id: id, version: 1, start, in: range[0], out: range[1], crossfade },
});

const deps = () => ({
  pool,
  store,
  jobsDir,
  resultTimeoutMs: 300_000,
  pollMs: 200,
  coverOverlay: renderCoverOverlay,
});

async function renderJob(project: string, kind: 'preview' | 'compose') {
  const queued = await call('POST', `/video-projects/${project}/render-jobs`, { kind });
  expect(queued.status, JSON.stringify(queued.body)).toBe(202);
  expect(await runMediaJob(deps())).toBe(true);
  const { rows } = await pool.query<Json>(
    'SELECT status, attempts, error, result FROM cntn.media_job WHERE id = $1',
    [queued.body['id']],
  );
  return rows[0] as {
    status: string;
    error: string | null;
    result: { outputs: Json[]; sources: Json[] };
  };
}

describe('T-555 video project renders', () => {
  let project = '';

  it('composes a 3-track timeline to WebM of its length and the preset’s frame', async () => {
    const timeline = {
      tracks: [
        { kind: 'visual', items: [clip(ids.clipA, 0, [0, 6]), clip(ids.clipB, 5, [20, 26], 1)] },
        {
          kind: 'visual',
          items: [
            { type: 'text', text: 'تخفیف پاییزه ۲۰٪', start: 1, duration: 3 },
            { type: 'image', asset_id: ids.photo, version: 1, start: 7, duration: 2 },
          ],
        },
        {
          kind: 'audio',
          items: [
            {
              type: 'audio',
              asset_id: ids.music,
              version: 1,
              start: 0,
              in: 0,
              out: 11,
              gain_db: -12,
              fade_out: 1,
            },
          ],
        },
      ],
    };
    const made = await call('POST', '/video-projects', {
      business_unit_id: ids.unit,
      title: 'ویدئوی پاییز',
      preset: '9:16',
      timeline,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    project = String(made.body['id']);
    const done = await renderJob(project, 'compose');
    expect(done.error).toBeNull();
    expect(done.status).toBe('done');
    const output = done.result.outputs[0] as Json;
    expect(Math.abs(Number(output['duration']) - 11)).toBeLessThanOrEqual(0.1);
    expect([output['width'], output['height']]).toEqual([480, 854]);
    expect(Number(output['width']) / Number(output['height'])).toBeCloseTo(9 / 16, 2);
    const { rows } = await pool.query<Json>(
      `SELECT a.kind, a.title, a.business_unit_id, a.usage_rights, a.licence_expires_at,
              v.file_type, v.object_key
         FROM cntn.asset a JOIN cntn.asset_version v ON v.asset_id = a.id WHERE a.id = $1`,
      [output['asset_id']],
    );
    expect(rows[0]).toMatchObject({
      kind: 'video',
      title: 'ویدئوی پاییز',
      business_unit_id: ids.unit,
      usage_rights: 'مجوز یک‌ساله',
      licence_expires_at: new Date('2031-01-01T00:00:00Z'),
      file_type: 'webm',
    });
    const file = await store.get(String(rows[0]?.['object_key']));
    expect(file.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
  });

  it('lists every source asset version on the output', async () => {
    const { rows } = await pool.query<{ source_asset_id: string; source_version: number }>(
      `SELECT s.source_asset_id, s.source_version FROM cntn.asset_source s
         JOIN cntn.asset a ON a.id = s.asset_id
         JOIN cntn.media_job j ON j.id = a.media_job_id WHERE j.video_project_id = $1`,
      [project],
    );
    const sources = rows.map((row) => `${row.source_asset_id}/${row.source_version}`).sort();
    const all = [ids.clipA, ids.clipB, ids.music, ids.photo];
    expect(sources).toEqual(all.map((id) => `${id}/1`).sort());
  });

  it('previews at 360p', async () => {
    const done = await renderJob(project, 'preview');
    const output = done.result.outputs[0] as Json;
    expect([done.status, output['width'], output['height']]).toEqual(['done', 360, 640]);
    expect(Math.abs(Number(output['duration']) - 11)).toBeLessThanOrEqual(0.1);
  });

  it('fails a render whose source was deleted after it was queued', async () => {
    const queued = await call('POST', `/video-projects/${project}/render-jobs`, {
      kind: 'preview',
    });
    await pool.query('UPDATE cntn.asset SET deleted_at = now() WHERE id = $1', [ids.photo]);
    expect([await runMediaJob(deps()), await runMediaJob(deps())]).toEqual([true, true]);
    const { rows } = await pool.query<Json>(
      'SELECT status, error FROM cntn.media_job WHERE id = $1',
      [queued.body['id']],
    );
    expect(rows[0]).toEqual({ status: 'failed', error: 'VIDEO_SOURCE_INVALID' });
  });
});
