// @integration — T-516 media jobs (CNT-011/012, ADR-010) with the real sandboxed runner image
// (services/media-worker: FFmpeg 7.1 LGPL, no network protocols, run with no network), a migrated
// DB and S3. A 60 s sample gives two 9:16 clips of the expected durations (ffprobe in the runner);
// a job whose input reaches for the network fails; an oversized input is refused before queueing;
// a job no runner answers is taken again once, then fails visibly. T-519: a cover renders at every
// target size in the sandbox (no network interface) and the brand guard flags an off-palette colour.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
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
import { sampleVideo, seedAsset, seedCoverBrand, type AssetFile } from './test-support/media.ts';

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
const ids = { unit: '', template: '', sample: '' };
type Json = Record<string, unknown>;

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

/** A video asset whose version 1 is `body` (stored in S3 unless `size` fakes a size). */
const asset = (title: string, file: AssetFile) =>
  seedAsset({ pool, store }, { tenant, unit: ids.unit, owner: writer.id, title }, file);

/** A brand with an approved white-and-orange palette (its approver is a second person). */
async function seedBrand(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  const approver = await createPerson(pool, issuer, {
    tenantId: tenant,
    role: 'brand_approver',
    businessUnitId: ids.unit,
    scope: { type: 'business_unit', id: ids.unit },
  });
  const seed = { tenant, unit: ids.unit, writer: writer.id, approver: approver.id };
  ids.template = await seedCoverBrand(pool, seed);
}

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'media', 'رسانه')", [
    tenant,
  ]);
  ids.unit = await one(
    'INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, $2) RETURNING id',
    [tenant, 'الف'],
  );
  writer = await createPerson(pool, issuer, {
    tenantId: tenant,
    role: 'content_creator',
    businessUnitId: ids.unit,
    scope: { type: 'business_unit', id: ids.unit },
  });
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id, activated_at)
     VALUES ('feature.content.media', $1, 'prod', 'true', 1, 'active', $2, now())`,
    [tenant, writer.id],
  );
  await seedBrand(issuer);
}

beforeAll(async () => {
  jobsDir = mkdtempSync(join(tmpdir(), 'lavin-media-'));
  await GenericContainer.fromDockerfile(
    join(import.meta.dirname, '../../../services/media-worker'),
  ).build(IMAGE, { deleteOnExit: false });
  [db, seaweed, runner] = await Promise.all([
    migratedDatabase(),
    startSeaweed(),
    new GenericContainer(IMAGE)
      .withNetworkMode('none')
      .withUser('root')
      .withEnvironment({ MEDIA_WALL_SECONDS: '120' })
      .withBindMounts([{ source: jobsDir, target: '/jobs' }])
      .start(),
  ]);
  pool = new pg.Pool(db.app);
  store = objectStore({ ...seaweed, bucket: 'lavin-media' });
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

async function queue(assetId: string, body: Json) {
  const reply = await app.inject({
    method: 'POST',
    url: `/api/v1/assets/${assetId}/media-jobs`,
    headers: writer.headers,
    payload: body,
  });
  return { status: reply.statusCode, body: reply.json() as Json };
}

const deps = (dir = jobsDir, resultTimeoutMs = 120_000) => ({
  pool,
  store,
  jobsDir: dir,
  resultTimeoutMs,
  pollMs: 200,
  coverOverlay: renderCoverOverlay,
});
const job = async (id: unknown) =>
  (
    await pool.query<Json>(
      'SELECT status, attempts, error, result FROM cntn.media_job WHERE id = $1',
      [id],
    )
  ).rows[0] as Json;

const sample = () => sampleVideo(runner, jobsDir);

describe('T-516 media jobs', () => {
  it('cuts a 60 s video into two 9:16 clips of the expected durations', async () => {
    const video = await asset('نمونه', {
      body: await sample(),
      fileType: 'webm',
      media: 'video/webm',
    });
    ids.sample = video;
    const queued = await queue(video, {
      kind: 'clips',
      ranges: [
        { start: 0, end: 10 },
        { start: 20, end: 35 },
      ],
      crop_9_16: true,
    });
    expect(queued.status, JSON.stringify(queued.body)).toBe(202);
    expect(await runMediaJob(deps())).toBe(true);
    const done = await job(queued.body['id']);
    expect(done).toMatchObject({ status: 'done', attempts: 1 });
    const result = done['result'] as { input: Json; outputs: Json[] };
    expect(Number(result.input['duration'])).toBeCloseTo(60, 0);
    expect(result.outputs).toHaveLength(2);
    const [first, second] = result.outputs;
    expect(Number(first?.['duration'])).toBeCloseTo(10, 0);
    expect(Number(second?.['duration'])).toBeCloseTo(15, 0);
    for (const output of result.outputs) {
      expect(output['height']).toBe(360);
      expect(Number(output['width']) / Number(output['height'])).toBeCloseTo(9 / 16, 2);
    }
    const derived = await pool.query<Json>(
      `SELECT a.derived_from, a.media_job_id, v.file_type FROM cntn.asset a
         JOIN cntn.asset_version v ON v.asset_id = a.id WHERE a.derived_from = $1`,
      [video],
    );
    expect(derived.rows).toHaveLength(2);
    expect(
      derived.rows.every(
        (row) => row['file_type'] === 'webm' && row['media_job_id'] === queued.body['id'],
      ),
    ).toBe(true);
  });

  it('fails a job whose input reaches for the network', async () => {
    const playlist = Buffer.from(
      '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nhttp://203.0.113.5/seg.ts\n#EXT-X-ENDLIST\n',
    );
    const hls = await asset('پیوند شبکه', { body: playlist, fileType: 'mp4', media: 'video/mp4' });
    const queued = await queue(hls, { kind: 'transcode' });
    expect(queued.status).toBe(202);
    await runMediaJob(deps());
    await runMediaJob(deps());
    expect(await job(queued.body['id'])).toMatchObject({
      status: 'failed',
      attempts: 2,
      error: 'MEDIA_UNREADABLE',
    });
  });

  it('refuses an oversized input before queueing', async () => {
    const big = await asset('بزرگ', {
      size: 600 * 1024 * 1024,
      fileType: 'mp4',
      media: 'video/mp4',
    });
    const refused = await queue(big, { kind: 'probe' });
    expect([refused.status, refused.body['code']]).toEqual([413, 'MEDIA_TOO_LARGE']);
    const rows = await pool.query('SELECT 1 FROM cntn.media_job WHERE asset_id = $1', [big]);
    expect(rows.rows).toHaveLength(0);
  });

  it('takes a job nobody answers again once, then fails it visibly', async () => {
    const video = await asset('بی‌پاسخ', {
      body: Buffer.from('x'),
      fileType: 'webm',
      media: 'video/webm',
    });
    const queued = await queue(video, { kind: 'probe' });
    const silent = mkdtempSync(join(tmpdir(), 'lavin-silent-'));
    await runMediaJob(deps(silent, 1_000));
    expect(await job(queued.body['id'])).toMatchObject({
      status: 'queued',
      attempts: 1,
      error: null,
    });
    await runMediaJob(deps(silent, 1_000));
    expect(await job(queued.body['id'])).toMatchObject({
      status: 'failed',
      attempts: 2,
      error: 'MEDIA_TIMEOUT',
    });
    const list = await app.inject({
      method: 'GET',
      url: `/api/v1/assets/${video}/media-jobs`,
      headers: writer.headers,
    });
    expect((list.json() as { items: Json[] }).items[0]).toMatchObject({
      status: 'failed',
      error: 'MEDIA_TIMEOUT',
    });
    rmSync(silent, { recursive: true, force: true });
  });

  it('renders a cover at every size in the sandbox and flags an off-palette colour', async () => {
    const reply = await app.inject({
      method: 'POST',
      url: '/api/v1/content/covers',
      headers: writer.headers,
      payload: {
        template_id: ids.template,
        background_asset_id: ids.sample,
        frame_at: 5,
        layers: [
          { text: 'جشنوارهٔ زمستان', role: 'title' },
          { text: 'تا ۳۰٪ تخفیف', role: 'subtitle', color: '#ff00ff' },
        ],
        logo: true,
        sizes: ['story', 'post', 'thumbnail'],
      },
    });
    expect(reply.statusCode, reply.body).toBe(202);
    const cover = reply.json() as { id: string; params: Json };
    expect(cover.params['checks']).toEqual(
      expect.arrayContaining([
        { key: 'palette', status: 'fail', reasons: [{ code: 'off_palette', value: '#ff00ff' }] },
        { key: 'fonts', status: 'pass', reasons: [] },
      ]),
    );
    expect(await runMediaJob(deps())).toBe(true);
    const done = await job(cover.id);
    expect(done['status'], JSON.stringify(done)).toBe('done');
    const result = done['result'] as { outputs: Json[]; checks: Json[]; brandguard: string };
    expect(result.outputs.map((item) => [item['width'], item['height']])).toEqual([
      [1080, 1920],
      [1080, 1080],
      [1280, 720],
    ]);
    expect(result.brandguard).toBe('fail');
    expect(result.checks).toEqual(
      expect.arrayContaining([{ key: 'logo_safe_area', status: 'pass', reasons: [] }]),
    );
    const net = await runner.exec(['sh', '-c', 'ls /sys/class/net']);
    expect(net.output.trim()).toBe('lo');
  });
});
