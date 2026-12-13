// @integration — T-518 speech to text of a video asset end to end (CNT-011, ADR-010): the API
// queues a `transcript` job, the sandboxed media worker (no network) extracts 16 kHz mono PCM16,
// the Lavin worker streams it to the real AI gateway, whose STT runner (services/stt-service, no
// network) transcribes it with the pinned Persian model. The video is three FLEURS fa_ir test
// sentences (CC-BY-4.0, test data only) over a black picture. Needs `pnpm stt:fetch-model` and
// `pnpm stt:fetch-samples`; run with `pnpm --filter @lavin/worker test:stt` (CI matrix `stt`).
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildServer, ollamaDriver, serviceTokenVerifier } from '@lavin/ai-gateway';
import {
  buildApp,
  contentRoutes,
  createAuditStore,
  createTokenVerifier,
  runMediaJob,
} from '@lavin/api';
import { loadAccess } from '@lavin/authz';
import { objectStore, type ObjectStore } from '@lavin/files';
import { normalizePersian } from '@lavin/i18n';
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
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migratedDatabase } from './test-support/bpm.ts';
import { seedAsset } from './test-support/media.ts';

disableRyukOnWindows();
const REPO = resolve(import.meta.dirname, '../../..');
const MODEL_DIR = process.env['STT_MODEL_DIR'] ?? join(REPO, 'infra/compose/stt-models');
const SAMPLES_DIR = process.env['STT_SAMPLES_DIR'] ?? join(REPO, 'infra/compose/stt-samples');
const MODEL = 'faster-whisper-large-v3-turbo-persian-int8@a965a9c';
for (const needed of [join(MODEL_DIR, 'model.bin'), join(SAMPLES_DIR, 'samples.tsv')]) {
  if (!existsSync(needed))
    throw new Error(`${needed} is missing: run pnpm stt:fetch-model and pnpm stt:fetch-samples`);
}

const tenant = randomUUID();
const dirs = { media: '', stt: '' };
const containers: StartedTestContainer[] = [];
let db: Awaited<ReturnType<typeof migratedDatabase>>;
let seaweed: StartedSeaweed;
let pool: pg.Pool;
let store: ObjectStore;
let app: Awaited<ReturnType<typeof buildApp>>;
let gateway: ReturnType<typeof buildServer>;
let gatewayUrl: string;
let workerToken: string;
let writer: TestPerson;
let video: string;
type Json = Record<string, unknown>;

const SAMPLES = readFileSync(join(SAMPLES_DIR, 'samples.tsv'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .slice(0, 3)
  .map((line) => line.split('\t') as [string, string]);
/** Seconds of speech: the WAV files' data over their byte rate (44-byte headers from fetch.py). */
const SPEECH_SECONDS = SAMPLES.reduce((sum, [file]) => {
  const bytes = readFileSync(join(SAMPLES_DIR, file));
  return sum + (bytes.length - 44) / bytes.readUInt32LE(28);
}, 0);

async function sandboxed(dockerfile: string, tag: string, setup: (c: GenericContainer) => void) {
  await GenericContainer.fromDockerfile(join(REPO, dockerfile)).build(tag, {
    deleteOnExit: false,
  });
  const container = new GenericContainer(tag).withNetworkMode('none').withUser('root');
  setup(container);
  return container.start();
}

const startMediaRunner = () =>
  sandboxed('services/media-worker', 'lavin-media-worker:test', (container) =>
    container
      .withEnvironment({ MEDIA_WALL_SECONDS: '300' })
      .withBindMounts([{ source: dirs.media, target: '/jobs' }]),
  );

const startSttRunner = () =>
  sandboxed('services/stt-service', 'lavin-stt:test', (container) =>
    container
      .withEnvironment({
        STT_MODEL_NAME: MODEL,
        STT_THREADS: String(Math.min(8, availableParallelism())),
      })
      .withBindMounts([
        { source: dirs.stt, target: '/jobs' },
        { source: MODEL_DIR, target: '/model', mode: 'ro' },
      ])
      .withWaitStrategy(Wait.forLogMessage('stt.ready'))
      .withStartupTimeout(300_000),
  );

/** The three sentences one after another over a black 640×360 picture, made by the runner's FFmpeg. */
async function speechVideo(runner: StartedTestContainer) {
  const inputs = SAMPLES.flatMap(([file], index) => {
    copyFileSync(join(SAMPLES_DIR, file), join(dirs.media, `speech-${index}.wav`));
    return ['-i', `/jobs/speech-${index}.wav`];
  });
  const joined = '[1:a][2:a][3:a]concat=n=3:v=0:a=1[a]';
  const encode = [
    '-c:v',
    'libvpx-vp9',
    '-deadline',
    'realtime',
    '-cpu-used',
    '8',
    '-c:a',
    'libopus',
  ];
  const made = await runner.exec([
    ...['ffmpeg', '-hide_banner', '-loglevel', 'error'],
    ...['-f', 'lavfi', '-i', 'color=c=black:size=640x360:rate=25', ...inputs],
    ...['-filter_complex', joined, '-map', '0:v', '-map', '[a]', '-shortest', ...encode],
    ...['-y', '/jobs/speech.webm'],
  ]);
  if (made.exitCode !== 0) throw new Error(`speech video: ${made.output}`);
  return readFileSync(join(dirs.media, 'speech.webm'));
}

async function activate(key: string, value: unknown) {
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id, activated_at)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4, now())`,
    [key, tenant, JSON.stringify(value), writer.id],
  );
}

async function seed(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'stt', 'گفتار')", [
    tenant,
  ]);
  const unit = await pool.query<{ id: string }>(
    "INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, 'الف') RETURNING id",
    [tenant],
  );
  const unitId = String(unit.rows[0]?.id);
  writer = await createPerson(pool, issuer, {
    tenantId: tenant,
    role: 'content_creator',
    businessUnitId: unitId,
    scope: { type: 'business_unit', id: unitId },
  });
  await syncDefinitions(pool, CATALOG);
  for (const key of ['feature.content.media', 'feature.content.transcripts'])
    await activate(key, true);
  await activate('ai.stt_minutes_per_month', 10);
  workerToken = await issuer.token('service-account-lavin-worker', {
    tenant_id: tenant,
    azp: 'lavin-worker',
    principal_type: 'service',
  });
  return unitId;
}

async function startServers(issuer: Awaited<ReturnType<typeof createTestIssuer>>) {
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
  gateway = buildServer({
    pool,
    verify: serviceTokenVerifier(
      { issuer: issuer.issuer, jwksUrl: 'http://unused.test' },
      async () => issuer.publicKey,
    ),
    // Not called: transcription never goes to a language model.
    ollama: ollamaDriver({ baseUrl: 'http://127.0.0.1:9' }),
    stt: { jobsDir: dirs.stt, maxSeconds: 600, pollMs: 100 },
  });
  gatewayUrl = await gateway.listen({ host: '127.0.0.1', port: 0 });
}

beforeAll(async () => {
  dirs.media = mkdtempSync(join(tmpdir(), 'lavin-speech-media-'));
  dirs.stt = mkdtempSync(join(tmpdir(), 'lavin-speech-stt-'));
  const [database, weed, media, stt] = await Promise.all([
    migratedDatabase(),
    startSeaweed(),
    startMediaRunner(),
    startSttRunner(),
  ]);
  [db, seaweed] = [database, weed];
  containers.push(media, stt);
  pool = new pg.Pool(db.app);
  store = objectStore({ ...seaweed, bucket: 'lavin-speech' });
  await store.ensureBucket();
  const issuer = await createTestIssuer();
  const unit = await seed(issuer);
  await startServers(issuer);
  video = await seedAsset(
    { pool, store },
    { tenant, unit, owner: writer.id, title: 'گفتار' },
    { body: await speechVideo(media), fileType: 'webm', media: 'video/webm' },
  );
}, 1_800_000);

afterAll(async () => {
  await app?.close();
  await gateway?.close();
  await pool?.end();
  await containers[0]?.exec(['find', '/jobs', '-mindepth', '1', '-delete']);
  await Promise.all([db?.container.stop(), seaweed?.stop(), ...containers.map((c) => c.stop())]);
  for (const dir of Object.values(dirs)) if (dir) rmSync(dir, { recursive: true, force: true });
});

async function call(method: 'GET' | 'POST', url: string) {
  const reply = await app.inject({ method, url: `/api/v1${url}`, headers: writer.headers });
  return { status: reply.statusCode, text: reply.body, json: () => reply.json() as Json };
}

const words = (text: string) =>
  normalizePersian(text)
    .replace(/[\p{P}\u200c]/gu, ' ')
    .split(/\s+/u)
    .filter(Boolean);

type Segment = { start: number; end: number; text: string };

/** Ordered, inside the speech, normalised, and words that the read sentences contain. */
function checkSegments(segments: Segment[]) {
  segments.forEach((segment, index) => {
    expect(segment.end).toBeGreaterThanOrEqual(segment.start);
    expect(segment.start).toBeGreaterThanOrEqual(segments[index - 1]?.end ?? 0);
    expect(segment.text).toBe(normalizePersian(segment.text));
  });
  expect(segments.at(-1)?.end ?? 0).toBeLessThanOrEqual(SPEECH_SECONDS + 0.5);
  const reference = new Set(SAMPLES.flatMap(([, text]) => words(text)));
  const heard = segments.flatMap((segment) => words(segment.text));
  const known = heard.filter((word) => reference.has(word)).length / heard.length;
  console.info(
    `T-518 STT: ${segments.length} segments, ${heard.length} words, ${(known * 100).toFixed(1)}% in the read sentences`,
  );
  expect(known, heard.join(' ')).toBeGreaterThanOrEqual(0.8);
}

describe('T-518 speech to text of a video asset', () => {
  it('turns the speech of a video into a Persian transcript with its provenance', async () => {
    const queued = await call('POST', `/assets/${video}/transcripts/generate`);
    expect(queued.status, queued.text).toBe(202);
    const deps = { pool, store, jobsDir: dirs.media, resultTimeoutMs: 300_000, pollMs: 200 };
    const ai = { url: gatewayUrl, token: async () => workerToken };
    expect(await runMediaJob({ ...deps, gateway: ai })).toBe(true);
    const { rows } = await pool.query<Json>(
      'SELECT status, attempts, error, result FROM cntn.media_job WHERE id = $1',
      [queued.json()['id']],
    );
    const job = rows[0] as Json;
    expect(job, JSON.stringify(job)).toMatchObject({ status: 'done', attempts: 1 });
    const result = job['result'] as { transcript_id: string; audio_seconds: number };
    // The container may run longer than its audio (-shortest stops on encoder packets).
    expect(Math.abs(result.audio_seconds - SPEECH_SECONDS)).toBeLessThanOrEqual(0.2);

    const transcript = (await call('GET', `/transcripts/${result.transcript_id}`)).json();
    expect(transcript).toMatchObject({ language: 'fa', origin: 'stt', reviewed: true });
    expect(transcript['ai']).toMatchObject({ model_version: MODEL });
    checkSegments(transcript['segments'] as Segment[]);

    const trace = await pool.query<{ audio_ms: number }>(
      "SELECT audio_ms FROM aiml.response_trace WHERE tenant_id = $1 AND purpose = 'transcribe'",
      [tenant],
    );
    expect(trace.rows.map((row) => Math.round(row.audio_ms / 1000))).toEqual([
      Math.round(result.audio_seconds),
    ]);
    const srt = await call('GET', `/transcripts/${result.transcript_id}/subtitles?format=srt`);
    expect(srt.status, srt.text).toBe(200);
    expect(srt.text.startsWith('1\n')).toBe(true);
  });
});
