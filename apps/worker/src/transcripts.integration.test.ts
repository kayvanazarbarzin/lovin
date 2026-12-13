// @integration — T-518 transcripts on the media worker (CNT-011, ADR-010) with the real sandboxed
// runner image (FFmpeg 7.1 LGPL, run with no network), a migrated DB and S3. A person's transcript
// burned into a 60 s video gives a WebM of the same duration whose bottom band differs from the
// source while a cue is shown and stays as it was between cues (also when a cue ends after the
// video); an unreviewed AI transcript is neither burned in nor exported; speech to text without an
// AI gateway fails visibly after its retry (the path through the real STT service:
// transcript-stt.integration.test.ts).
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import { renderSubtitleCue } from './content-subtitle.ts';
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
const ids = { unit: '', video: '' };
type Json = Record<string, unknown>;

const SEGMENTS = [
  { start: 2, end: 6, text: 'سلام، به آموزش لاوین خوش آمدید.' },
  {
    start: 10,
    end: 20,
    text:
      'در این ویدئو نشان می‌دهیم که فروشندگان چطور پیگیری مشتریان را زمان‌بندی می‌کنند ' +
      'و گزارش هفتگی فروش را از داشبورد لاوین می‌گیرند.',
  },
  { start: 40, end: 44, text: 'Lavin CRM — پایان' },
  // Ends after the 60 s video (speech to text and people do this): the output must not grow.
  { start: 57, end: 66, text: 'و این زیرنویس پس از پایان ویدئو هم ادامه دارد.' },
];

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'subs', 'زیرنویس')", [
    tenant,
  ]);
  const unit = await pool.query<{ id: string }>(
    "INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, 'الف') RETURNING id",
    [tenant],
  );
  ids.unit = String(unit.rows[0]?.id);
  writer = await createPerson(pool, issuer, {
    tenantId: tenant,
    role: 'content_creator',
    businessUnitId: ids.unit,
    scope: { type: 'business_unit', id: ids.unit },
  });
  for (const key of ['feature.content.media', 'feature.content.transcripts'])
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id, activated_at)
       VALUES ($1, $2, 'prod', 'true', 1, 'active', $3, now())`,
      [key, tenant, writer.id],
    );
}

beforeAll(async () => {
  jobsDir = mkdtempSync(join(tmpdir(), 'lavin-subs-'));
  await GenericContainer.fromDockerfile(
    join(import.meta.dirname, '../../../services/media-worker'),
  ).build(IMAGE, { deleteOnExit: false });
  [db, seaweed, runner] = await Promise.all([
    migratedDatabase(),
    startSeaweed(),
    new GenericContainer(IMAGE)
      .withNetworkMode('none')
      .withUser('root')
      .withEnvironment({ MEDIA_WALL_SECONDS: '180' })
      .withBindMounts([{ source: jobsDir, target: '/jobs' }])
      .start(),
  ]);
  pool = new pg.Pool(db.app);
  store = objectStore({ ...seaweed, bucket: 'lavin-subs' });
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
  const sample = await sampleVideo(runner, jobsDir);
  ids.video = await seedAsset(
    { pool, store },
    { tenant, unit: ids.unit, owner: writer.id, title: 'آموزش' },
    { body: sample, fileType: 'webm', media: 'video/webm' },
  );
}, 1_800_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await runner?.exec(['find', '/jobs', '-mindepth', '1', '-delete']);
  await Promise.all([db?.container.stop(), seaweed?.stop(), runner?.stop()]);
  rmSync(jobsDir, { recursive: true, force: true });
});

async function call(method: 'GET' | 'POST', url: string, payload?: object) {
  const reply = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: writer.headers,
    ...(payload ? { payload } : {}),
  });
  return { status: reply.statusCode, text: reply.body, json: () => reply.json() as Json };
}

const deps = () => ({
  pool,
  store,
  jobsDir,
  resultTimeoutMs: 180_000,
  pollMs: 200,
  subtitleCue: renderSubtitleCue,
});
const job = async (id: unknown) =>
  (
    await pool.query<Json>(
      'SELECT status, attempts, error, result FROM cntn.media_job WHERE id = $1',
      [id],
    )
  ).rows[0] as Json;

/** Mean absolute difference (0–255) of the bottom quarter of two videos' frames at `at`. */
async function bandDifference(first: string, second: string, at: number) {
  const band = async (file: string, name: string) => {
    const crop = ['-vf', 'crop=iw:ih/4:0:ih*3/4,format=gray', '-f', 'rawvideo'];
    const args = ['-v', 'error', '-ss', at.toFixed(3), '-i', `/jobs/${file}`, '-frames:v', '1'];
    const run = await runner.exec(['ffmpeg', ...args, ...crop, '-y', `/jobs/${name}`]);
    if (run.exitCode !== 0) throw new Error(run.output);
    return readFileSync(join(jobsDir, name));
  };
  const [a, b] = [await band(first, 'a.gray'), await band(second, 'b.gray')];
  let sum = 0;
  for (let index = 0; index < a.length; index += 1)
    sum += Math.abs((a[index] ?? 0) - (b[index] ?? 0));
  return sum / a.length;
}

describe('T-518 transcripts on the media worker', () => {
  it('burns a reviewed transcript into a video of the same duration, only while cues show', async () => {
    const created = await call('POST', `/assets/${ids.video}/transcripts`, { segments: SEGMENTS });
    expect(created.status, created.text).toBe(201);
    const queued = await call('POST', `/transcripts/${String(created.json()['id'])}/burn-in`);
    expect(queued.status, queued.text).toBe(202);
    expect(queued.json()).toMatchObject({ kind: 'burn_in', params: { transcript_version: 1 } });
    expect(await runMediaJob(deps())).toBe(true);
    const done = await job(queued.json()['id']);
    expect(done, JSON.stringify(done)).toMatchObject({ status: 'done', attempts: 1 });
    const result = done['result'] as { input: Json; outputs: Json[] };
    expect(result.outputs).toHaveLength(1);
    const output = result.outputs[0] as Json;
    const drift = Math.abs(Number(output['duration']) - Number(result.input['duration']));
    expect(drift).toBeLessThanOrEqual(0.1);
    expect(output).toMatchObject({ width: 640, height: 360 });
    const stored = await pool.query<{ object_key: string; title: string }>(
      `SELECT v.object_key, a.title FROM cntn.asset a JOIN cntn.asset_version v ON v.asset_id = a.id
        WHERE a.id = $1`,
      [output['asset_id']],
    );
    expect(stored.rows[0]?.title).toContain('زیرنویس‌دار');
    writeFileSync(
      join(jobsDir, 'subtitled.webm'),
      await store.get(String(stored.rows[0]?.object_key)),
    );
    const shown = await bandDifference('sample.webm', 'subtitled.webm', 4);
    const between = await bandDifference('sample.webm', 'subtitled.webm', 30);
    console.log(JSON.stringify({ drift, shown, between }));
    expect(shown).toBeGreaterThan(8);
    expect(between).toBeLessThan(shown / 3);
  });

  it('neither burns in nor exports an unreviewed AI transcript', async () => {
    const created = await call('POST', `/assets/${ids.video}/transcripts`, { segments: SEGMENTS });
    const id = String(created.json()['id']);
    await pool.query(
      `INSERT INTO cntn.transcript_version (tenant_id, transcript_id, number, segments, origin, ai,
         created_by) VALUES ($1, $2, 2, $3, 'ai', '{"mode":"rewrite"}', $4)`,
      [tenant, id, JSON.stringify(SEGMENTS), writer.id],
    );
    await pool.query('UPDATE cntn.transcript SET current_version = 2, version = 2 WHERE id = $1', [
      id,
    ]);
    const burn = await call('POST', `/transcripts/${id}/burn-in`);
    expect(burn.status).toBe(409);
    expect(burn.json()['code']).toBe('TRANSCRIPT_NOT_REVIEWED');
    const srt = await call('GET', `/transcripts/${id}/subtitles?format=srt`);
    expect(srt.status).toBe(409);
  });

  it('fails speech to text visibly when no AI gateway is configured', async () => {
    const queued = await call('POST', `/assets/${ids.video}/transcripts/generate`);
    expect(queued.status, queued.text).toBe(202);
    const id = queued.json()['id'];
    expect(await runMediaJob(deps())).toBe(true);
    expect(await job(id)).toMatchObject({ status: 'queued', attempts: 1 });
    expect(await runMediaJob(deps())).toBe(true);
    expect(await job(id)).toMatchObject({
      status: 'failed',
      attempts: 2,
      error: 'STT_NOT_CONFIGURED',
    });
  });
});
