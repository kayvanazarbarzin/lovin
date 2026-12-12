// @integration — speech to text through the AI gateway (T-517, ADR-010) with the real STT runner:
// the services/stt-service image with no network, the model from STT_MODEL_DIR and the
// owner-approved sample set from STT_SAMPLES_DIR (Google FLEURS fa_ir test, CC-BY-4.0, test data
// only). Fetch both once with `pnpm stt:fetch-model` and `pnpm stt:fetch-samples`; run with
// `pnpm --filter @lavin/ai-gateway test:stt`. Checks the ADR-010 WER target (≤ 10 %, normalised as
// in docs/poc/stt-fa.md), monotonic timestamps, the tenant budget in audio minutes, refused audio.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseMatrix, seedMatrix } from '@lavin/authz';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import {
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { serviceTokenVerifier } from './auth.ts';
import { ollamaDriver } from './ollama-driver.ts';
import { buildServer } from './server.ts';
import { wordErrors } from './test-support/wer.ts';

disableRyukOnWindows();
const REPO = resolve(import.meta.dirname, '../../..');
const MODEL_DIR = process.env['STT_MODEL_DIR'] ?? join(REPO, 'infra/compose/stt-models');
const SAMPLES_DIR = process.env['STT_SAMPLES_DIR'] ?? join(REPO, 'infra/compose/stt-samples');
const SAMPLE_COUNT = Number(process.env['STT_SAMPLE_COUNT'] ?? 100);
const MODEL = 'faster-whisper-large-v3-turbo-persian-int8@a965a9c';
const IMAGE = 'lavin-stt:test';
for (const needed of [join(MODEL_DIR, 'model.bin'), join(SAMPLES_DIR, 'samples.tsv')]) {
  if (!existsSync(needed))
    throw new Error(`${needed} is missing: run pnpm stt:fetch-model and pnpm stt:fetch-samples`);
}

const tenants = { funded: randomUUID(), unfunded: randomUUID(), spent: randomUUID() };
const issuer = await createTestIssuer();
const tokens: Record<keyof typeof tenants, string> = { funded: '', unfunded: '', spent: '' };
let database: LavinDatabase;
let pool: pg.Pool;
let runner: StartedTestContainer;
let app: FastifyInstance;
let base: string;
let jobsDir: string;

async function startRunner() {
  await GenericContainer.fromDockerfile(join(REPO, 'services/stt-service')).build(IMAGE, {
    deleteOnExit: false,
  });
  return new GenericContainer(IMAGE)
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

async function migratedDatabase() {
  const started = await startLavinDatabase();
  const matrix = parseMatrix(
    await readFile(join(REPO, 'docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(started.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  return started;
}

beforeAll(async () => {
  jobsDir = mkdtempSync(join(tmpdir(), 'lavin-stt-'));
  [database, runner] = await Promise.all([migratedDatabase(), startRunner()]);
  pool = new pg.Pool({ ...database.app, max: 4 });
  for (const [slug, id] of Object.entries(tenants)) {
    await pool.query('INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $2, $3)', [
      id,
      slug,
      'گفتار',
    ]);
    tokens[slug as keyof typeof tenants] = await issuer.token('service-account-lavin-worker', {
      tenant_id: id,
      azp: 'lavin-worker',
      principal_type: 'service',
    });
  }
  await syncDefinitions(pool, CATALOG);
  await budget(tenants.funded, 600);
  await budget(tenants.spent, 1);
  app = buildServer({
    pool,
    verify: serviceTokenVerifier(
      { issuer: issuer.issuer, jwksUrl: 'http://unused.test' },
      async () => issuer.publicKey,
    ),
    // Not called: transcription never goes to a language model.
    ollama: ollamaDriver({ baseUrl: 'http://127.0.0.1:9' }),
    stt: { jobsDir, maxSeconds: 60, pollMs: 100 },
  });
  base = await app.listen({ host: '127.0.0.1', port: 0 });
}, 1_800_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await Promise.all([database?.container.stop(), runner?.stop()]);
  rmSync(jobsDir, { recursive: true, force: true });
});

async function budget(tenantId: string, minutes: number) {
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id, activated_at)
     VALUES ('ai.stt_minutes_per_month', $1, 'prod', $2, 1, 'active', $3, now())`,
    [tenantId, JSON.stringify(minutes), randomUUID()],
  );
}

/** A WAV header and `ms` of silence. */
function wav(ms: number, format = { rate: 16_000, channels: 1 }) {
  const data = Buffer.alloc(Math.round((format.rate * ms) / 1000) * 2 * format.channels);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(format.channels, 22);
  header.writeUInt32LE(format.rate, 24);
  header.writeUInt32LE(format.rate * 2 * format.channels, 28);
  header.writeUInt16LE(2 * format.channels, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

async function transcribe(tenant: keyof typeof tenants, audio: Buffer, type = 'audio/wav') {
  const response = await fetch(base + '/v1/transcribe', {
    method: 'POST',
    headers: { authorization: `Bearer ${tokens[tenant]}`, 'content-type': type },
    body: audio,
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function usage(tenantId: string) {
  const { rows } = await pool.query<{ calls: number; audio_ms: number }>(
    `SELECT count(*)::int AS calls, coalesce(sum(audio_ms), 0)::int AS audio_ms
       FROM aiml.response_trace WHERE tenant_id = $1`,
    [tenantId],
  );
  return rows[0] ?? { calls: 0, audio_ms: 0 };
}

function samples() {
  return readFileSync(join(SAMPLES_DIR, 'samples.tsv'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .slice(0, SAMPLE_COUNT)
    .map((line) => {
      const [file, reference] = line.split('\t') as [string, string];
      return { audio: readFileSync(join(SAMPLES_DIR, file)), reference };
    });
}

describe('the STT runner', () => {
  it('has no network', async () => {
    const probe = "import socket; socket.create_connection(('1.1.1.1', 53), 3)";
    const result = await runner.exec(['python', '-c', probe]);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toMatch(/unreachable|OSError/i);
  });
});

describe('POST /v1/transcribe refuses', () => {
  it('a tenant without budget, before reading the audio', async () => {
    const reply = await transcribe('unfunded', wav(1_000));
    expect(reply).toMatchObject({ status: 429, body: { code: 'STT_BUDGET_EXCEEDED' } });
    expect(await usage(tenants.unfunded)).toEqual({ calls: 0, audio_ms: 0 });
    expect(readdirSync(jobsDir)).toEqual([]);
  });

  it('audio beyond what is left of the month', async () => {
    await pool.query(
      `INSERT INTO aiml.response_trace (tenant_id, correlation_id, model_version, purpose, audio_ms)
       VALUES ($1, $2, $3, 'transcribe', 55000)`,
      [tenants.spent, randomUUID(), MODEL],
    );
    const reply = await transcribe('spent', wav(6_000));
    expect(reply).toMatchObject({ status: 429, body: { code: 'STT_BUDGET_EXCEEDED' } });
    expect(await usage(tenants.spent)).toEqual({ calls: 1, audio_ms: 55_000 });
  });

  it('audio that is not PCM16 mono 16 kHz, or not audio/wav', async () => {
    const before = await usage(tenants.funded);
    for (const format of [
      { rate: 8_000, channels: 1 },
      { rate: 16_000, channels: 2 },
    ]) {
      const reply = await transcribe('funded', wav(1_000, format));
      expect(reply).toMatchObject({ status: 415, body: { code: 'STT_UNSUPPORTED_AUDIO' } });
    }
    const json = await transcribe('funded', Buffer.from('{}'), 'application/json');
    expect(json.status).toBe(415);
    expect(await usage(tenants.funded)).toEqual(before);
  });

  it('audio longer than STT_MAX_SECONDS', async () => {
    const reply = await transcribe('funded', wav(61_000));
    expect(reply).toMatchObject({ status: 413, body: { code: 'STT_AUDIO_TOO_LONG' } });
  });

  it('a file the runner cannot read, and gives the reservation back', async () => {
    // The header says no samples follow, so the runner refuses it after the 1 s was reserved.
    const broken = Buffer.concat([wav(0), Buffer.alloc(32_000)]);
    const reply = await transcribe('funded', broken);
    expect(reply).toMatchObject({ status: 415, body: { code: 'STT_UNSUPPORTED_AUDIO' } });
    expect(await usage(tenants.funded)).toEqual({ calls: 0, audio_ms: 0 });
  });
});

describe('Persian sample set', () => {
  it('reaches the WER target with monotonic timestamps and counts the audio', async () => {
    const totals = { words: 0, errors: 0, audioMs: 0, busyMs: 0 };
    for (const sample of samples()) {
      const started = performance.now();
      const reply = await transcribe('funded', sample.audio);
      totals.busyMs += performance.now() - started;
      expect(reply.status).toBe(200);
      const segments = reply.body['segments'] as {
        start: number;
        end: number;
        text: string;
        confidence: number;
      }[];
      let previousEnd = 0;
      for (const part of segments) {
        expect(part.start).toBeGreaterThanOrEqual(previousEnd);
        expect(part.end).toBeGreaterThanOrEqual(part.start);
        expect(part.confidence).toBeGreaterThanOrEqual(0);
        expect(part.confidence).toBeLessThanOrEqual(1);
        expect(part.text).not.toMatch(/[يك۰-۹٠-٩]/u);
        previousEnd = part.end;
      }
      expect(reply.body['model_version']).toBe(MODEL);
      const hypothesis = segments.map((part) => part.text).join(' ');
      const counted = wordErrors(sample.reference, hypothesis);
      totals.words += counted.words;
      totals.errors += counted.errors;
      totals.audioMs += Number(reply.body['audio_seconds']) * 1000;
    }
    const wer = totals.errors / totals.words;
    const rtf = totals.busyMs / totals.audioMs;
    console.info(
      JSON.stringify({ samples: SAMPLE_COUNT, wer, rtf, audio_seconds: totals.audioMs / 1000 }),
    );
    expect(wer).toBeLessThanOrEqual(0.1);
    expect(await usage(tenants.funded)).toEqual({
      calls: SAMPLE_COUNT,
      audio_ms: Math.round(totals.audioMs),
    });
  });
});
