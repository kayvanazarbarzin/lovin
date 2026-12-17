// @integration — TTS round trip (T-558, CI job `tts`): for every speaker a tenant may pick in
// `cti.voice_bot`, one tts-service job reads the default consent notice, as the bot does (8 kHz),
// and the AI gateway's STT (stt-service, no network) must hear it back with CER ≤ 5 %. Voices and
// model: `pnpm tts:fetch-voices`, `pnpm stt:fetch-model` (or TTS_MODEL_DIR, STT_MODEL_DIR); run
// with `pnpm --filter @lavin/voice-bot test:tts`.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { VOICE_BOT_DEFAULT, VOICE_BOT_SPEAKERS } from '@lavin/settings';
import { disableRyukOnWindows } from '@lavin/test-kit';
import type { StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { synthesize, type GatewayOptions } from './index.ts';
import { transcribe } from './speech.ts';
import { characterErrorRate } from './test-support/cer.ts';
import { startTestGateway, type TestGateway } from './test-support/gateway.ts';
import { startStt, startTts } from './test-support/runners.ts';

disableRyukOnWindows();
const REPO = resolve(import.meta.dirname, '../../..');
const jobs = { stt: mkdtempSync(join(tmpdir(), 'lavin-stt-')), tts: mkdtempSync(join(tmpdir(), 'lavin-tts-')) };
const TEXT = VOICE_BOT_DEFAULT.consent_text;
const runners: StartedTestContainer[] = [];
let gateway: TestGateway;
let stt: GatewayOptions;

beforeAll(async () => {
  const started = await Promise.all([
    startTestGateway(REPO, jobs.stt),
    startStt({ repo: REPO, jobsDir: jobs.stt }),
    startTts({ repo: REPO, jobsDir: jobs.tts }),
  ]);
  gateway = started[0];
  runners.push(started[1], started[2]);
  const tenant = await gateway.addTenant({ flag: true, botMinutes: 10, sttMinutes: 60 });
  stt = { baseUrl: gateway.baseUrl, token: () => gateway.token(tenant) };
}, 1_800_000);

afterAll(async () => {
  await gateway?.stop();
  await Promise.all(runners.map((runner) => runner.stop()));
  for (const dir of Object.values(jobs)) rmSync(dir, { recursive: true, force: true });
});

it.each(VOICE_BOT_SPEAKERS)('alifthi / %s reads the consent notice back with CER ≤ 5 %%', async (speaker) => {
  const pcm = await synthesize({ jobsDir: jobs.tts, voice: VOICE_BOT_DEFAULT.voice, speaker, waitMs: 60_000 }, TEXT);
  expect(pcm.length / 16).toBeGreaterThan(3_000); // ms of 8 kHz PCM16: a whole sentence
  // Framed as the bot hands a caller's turn to STT: 200 ms before the speech and 400 ms after it.
  const heard = await transcribe(stt, Buffer.concat([Buffer.alloc(3_200), pcm, Buffer.alloc(6_400)]));
  const cer = characterErrorRate(TEXT, heard);
  console.info(JSON.stringify({ voice: VOICE_BOT_DEFAULT.voice, speaker, cer: Number(cer.toFixed(3)), heard }));
  expect(cer).toBeLessThanOrEqual(0.05);
});
