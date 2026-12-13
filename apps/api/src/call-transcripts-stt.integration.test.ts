// @integration — T-522 a call recording through the real speech-to-text path (CTI-008, ADR-010):
// three FLEURS fa_ir test sentences (CC-BY-4.0, test data only) brought down to 8 kHz as the PBX
// records calls, sealed in real object storage, opened and resampled to 16 kHz by the API, sent to
// the real AI gateway whose STT runner (services/stt-service, no network) transcribes them with
// the pinned Persian model, and stored waiting for review. Needs `pnpm stt:fetch-model` and
// `pnpm stt:fetch-samples`; run with `pnpm --filter @lavin/api test:stt` (CI matrix `stt`).
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildServer, ollamaDriver, serviceTokenVerifier } from '@lavin/ai-gateway';
import { objectStore, type ObjectStore } from '@lavin/files';
import { normalizePersian } from '@lavin/i18n';
import { kekFromBytes } from '@lavin/settings';
import { createTestIssuer, disableRyukOnWindows, startSeaweed } from '@lavin/test-kit';
import type pg from 'pg';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { queueCallTranscripts, runCallTranscription } from './modules/cti/index.ts';
import {
  monoWav,
  sealedRecording,
  seedConnection,
  setting,
} from './test-support/call-transcripts.ts';
import { startMigratedDatabase } from './test-support/database.ts';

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
const kek = kekFromBytes(randomBytes(32));
const SAMPLES = readFileSync(join(SAMPLES_DIR, 'samples.tsv'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .slice(0, 3)
  .map((line) => line.split('\t') as [string, string]);
let jobsDir = '';
let close: () => Promise<void>;
let pool: pg.Pool;
let store: ObjectStore;
let gatewayUrl: string;
let workerToken: string;
let recording: string;

/**
 * The read sentences one after another at 8 kHz: each pair of 16 kHz samples (fetch.py writes
 * 44-byte headers) is averaged, a plain low-pass before dropping every other sample.
 */
function telephoneSpeech() {
  const speech = Buffer.concat(
    SAMPLES.map(([file]) => readFileSync(join(SAMPLES_DIR, file)).subarray(44)),
  );
  const data = Buffer.alloc(Math.floor(speech.length / 4) * 2);
  for (let index = 0; index < data.length / 2; index += 1) {
    const pair = speech.readInt16LE(4 * index) + speech.readInt16LE(4 * index + 2);
    data.writeInt16LE(Math.round(pair / 2), 2 * index);
  }
  return monoWav(data, 8000);
}

async function startSttRunner(): Promise<StartedTestContainer> {
  await GenericContainer.fromDockerfile(join(REPO, 'services/stt-service')).build(
    'lavin-stt:test',
    {
      deleteOnExit: false,
    },
  );
  return new GenericContainer('lavin-stt:test')
    .withNetworkMode('none')
    .withUser('root')
    .withEnvironment({
      STT_MODEL_NAME: MODEL,
      STT_THREADS: String(Math.min(8, availableParallelism())),
    })
    .withBindMounts([
      { source: jobsDir, target: '/jobs' },
      { source: MODEL_DIR, target: '/model', mode: 'ro' },
    ])
    .withWaitStrategy(Wait.forLogMessage('stt.ready'))
    .withStartupTimeout(300_000)
    .start();
}

beforeAll(async () => {
  jobsDir = mkdtempSync(join(tmpdir(), 'lavin-call-stt-'));
  const [started, seaweed, runner] = await Promise.all([
    startMigratedDatabase(4),
    startSeaweed(),
    startSttRunner(),
  ]);
  pool = started.pool;
  store = objectStore({ ...seaweed, bucket: 'lavin-call-stt' });
  await store.ensureBucket();
  const issuer = await createTestIssuer();
  const connection = await seedConnection(pool, tenant);
  await setting(pool, tenant, 'feature.cti.transcription', true);
  await setting(pool, tenant, 'ai.stt_minutes_per_month', 10);
  workerToken = await issuer.token('service-account-lavin-worker', {
    tenant_id: tenant,
    azp: 'lavin-worker',
    principal_type: 'service',
  });
  const call = { tenant, connection, agent: null, queue: 'support', audio: telephoneSpeech() };
  recording = await sealedRecording({ pool, store, kek }, call);
  const gateway = buildServer({
    pool,
    verify: serviceTokenVerifier(
      { issuer: issuer.issuer, jwksUrl: 'http://unused.test' },
      async () => issuer.publicKey,
    ),
    // Not called: transcription never goes to a language model.
    ollama: ollamaDriver({ baseUrl: 'http://127.0.0.1:9' }),
    stt: { jobsDir, maxSeconds: 600, pollMs: 100 },
  });
  gatewayUrl = await gateway.listen({ host: '127.0.0.1', port: 0 });
  close = async () => {
    await gateway.close();
    await pool.end();
    await runner.exec(['find', '/jobs', '-mindepth', '1', '-delete']);
    await Promise.all([started.database.container.stop(), seaweed.stop(), runner.stop()]);
  };
}, 1_800_000);

afterAll(async () => {
  await close?.();
  if (jobsDir) rmSync(jobsDir, { recursive: true, force: true });
});

const words = (text: string) =>
  normalizePersian(text)
    .replace(/[\p{P}\u200c]/gu, ' ')
    .split(/\s+/u)
    .filter(Boolean);

type Segment = { start: number; end: number; text: string; confidence: number };

describe('T-522 a call recording through the real speech-to-text path', () => {
  it('stores a Persian transcript of an 8 kHz call with the model version', async () => {
    expect(await queueCallTranscripts(pool)).toBe(1);
    const gateway = { url: gatewayUrl, token: async () => workerToken };
    expect(await runCallTranscription({ pool, store, kek, gateway, timeoutMs: 900_000 })).toBe(
      true,
    );
    const { rows } = await pool.query<{
      status: string;
      ai: Record<string, unknown>;
      segments: Segment[];
    }>(
      `SELECT t.status, t.ai, v.segments FROM call.transcript t
         JOIN call.transcript_version v ON v.transcript_id = t.id AND v.number = t.current_version
       WHERE t.recording_id = $1`,
      [recording],
    );
    const transcript = rows[0];
    expect(transcript?.status, JSON.stringify(transcript)).toBe('review');
    expect(transcript?.ai).toMatchObject({ model_version: MODEL });
    const seconds = Number(transcript?.ai['audio_seconds']);
    const spoken = (telephoneSpeech().length - 44) / 16_000;
    expect(Math.abs(seconds - spoken)).toBeLessThanOrEqual(0.01);

    const segments = transcript?.segments ?? [];
    segments.forEach((segment, index) => {
      expect(segment.end).toBeGreaterThanOrEqual(segment.start);
      expect(segment.start).toBeGreaterThanOrEqual(segments[index - 1]?.end ?? 0);
      expect(segment.confidence).toBeGreaterThan(0);
    });
    expect(segments.at(-1)?.end ?? 0).toBeLessThanOrEqual(spoken + 0.5);
    const reference = new Set(SAMPLES.flatMap(([, text]) => words(text)));
    const heard = segments.flatMap((segment) => words(segment.text));
    const known = heard.filter((word) => reference.has(word)).length / heard.length;
    console.info(
      `T-522 STT: ${segments.length} segments, ${heard.length} words, ${(known * 100).toFixed(1)}% in the read sentences`,
    );
    expect(known, heard.join(' ')).toBeGreaterThanOrEqual(0.75);

    const trace = await pool.query<{ audio_ms: number }>(
      "SELECT audio_ms FROM aiml.response_trace WHERE tenant_id = $1 AND purpose = 'transcribe'",
      [tenant],
    );
    expect(trace.rows.map((row) => Math.round(row.audio_ms / 100))).toEqual([
      Math.round(seconds * 10),
    ]);
  });
});
