// @integration — T-516 media jobs (CNT-011/012, ADR-010) with the real sandboxed runner image
// (services/media-worker: FFmpeg 7.1 LGPL, no network protocols, run with no network), a migrated
// DB and S3. A 60 s sample gives two 9:16 clips of the expected durations (ffprobe in the runner);
// a job whose input reaches for the network fails; an oversized input is refused before queueing;
// a job no runner answers is taken again once, then fails visibly.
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
import { migratedDatabase } from './test-support/bpm.ts';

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
const ids = { unit: '' };
type Json = Record<string, unknown>;

const one = async (sql: string, values: unknown[]) =>
  String((await pool.query<{ id: string }>(sql, values)).rows[0]?.id);

/** An asset whose version 1 is `body` (stored in S3 unless `size` fakes a size). */
async function asset(
  title: string,
  input: { body?: Buffer; size?: number; fileType: string; media: string },
) {
  const id = await one(
    `INSERT INTO cntn.asset (tenant_id, business_unit_id, kind, title, owner_id)
     VALUES ($1, $2, 'video', $3, $4) RETURNING id`,
    [tenant, ids.unit, title, writer.id],
  );
  const key = `${tenant}/assets/${randomUUID()}`;
  if (input.body) await store.put(key, input.body, input.media);
  await pool.query(
    `INSERT INTO cntn.asset_version (tenant_id, asset_id, number, object_key, file_name, file_type,
       media_type, size_bytes, scan_status, created_by)
     VALUES ($1, $2, 1, $3, $4, $5, $6, $7, 'clean', $8)`,
    [
      tenant,
      id,
      key,
      `${title}.${input.fileType}`,
      input.fileType,
      input.media,
      input.size ?? input.body?.length ?? 1,
      writer.id,
    ],
  );
  return id;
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
});
const job = async (id: unknown) =>
  (
    await pool.query<Json>(
      'SELECT status, attempts, error, result FROM cntn.media_job WHERE id = $1',
      [id],
    )
  ).rows[0] as Json;

/** A 60 s 640×360 test video with a tone, made by the runner image's FFmpeg. */
async function sample() {
  const made = await runner.exec([
    'ffmpeg',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=60:size=640x360:rate=25',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=60',
    '-c:v',
    'libvpx-vp9',
    '-deadline',
    'realtime',
    '-cpu-used',
    '8',
    '-c:a',
    'libopus',
    '-shortest',
    '-y',
    '/jobs/sample.webm',
  ]);
  expect(made.exitCode, made.output).toBe(0);
  return readFileSync(join(jobsDir, 'sample.webm'));
}

describe('T-516 media jobs', () => {
  it('cuts a 60 s video into two 9:16 clips of the expected durations', async () => {
    const video = await asset('نمونه', {
      body: await sample(),
      fileType: 'webm',
      media: 'video/webm',
    });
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
});
