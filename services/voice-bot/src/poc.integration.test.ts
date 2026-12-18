// @integration — T-532 PoC (ADR-014), run by hand: `pnpm --filter @lavin/voice-bot test:poc`, with
// `VOICE_BOT_ENGINE=gpu` (STT on CUDA) and `OLLAMA_URL` of an Ollama on a GPU for the GPU run. Real
// STT (AI gateway + stt-service), the gateway's chat model (Ollama, `ai.models` default), real TTS
// (tts-service) and the test PBX: SIPp callers play Persian questions (synthesised with another
// speaker) to extension 6000; every call must end in a hand-off that rings agent 101 once. Writes
// per-turn timings, p50/p95 and the actions to infra/compose/voice-bot-poc/<engine>.json.
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildServer, ollamaDriver, serviceTokenVerifier } from '@lavin/ai-gateway';
import { parseMatrix, seedMatrix } from '@lavin/authz';
import { CATALOG, syncDefinitions } from '@lavin/settings';
import { createTestIssuer, disableRyukOnWindows, MIGRATIONS_DIR, startLavinDatabase, withClient } from '@lavin/test-kit';
import pg from 'pg';
import type { StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { gatewaySpeech, type HandoffRequest, startVoiceBot, synthesize, type TurnReport, type VoiceBot } from './index.ts';
import { DEFAULT_CONSENT, openGate } from './test-support/gate.ts';
import { agentInvites, placeCall, startBotPbx, waitFor, type BotPbx } from './test-support/pbx.ts';
import { ENGINE, startStt, startTts } from './test-support/runners.ts';

disableRyukOnWindows();
const REPO = resolve(import.meta.dirname, '../../..');
const OLLAMA_URL = process.env['OLLAMA_URL'] ?? 'http://127.0.0.1:11434';
const ROUNDS = Number(process.env['VOICE_BOT_ROUNDS'] ?? 2);
const REPLY_WAIT_MS = Number(process.env['VOICE_BOT_REPLY_WAIT_MS'] ?? (ENGINE === 'gpu' ? 12_000 : 30_000));
const BOT_VOICE = { voice: 'alifthi', speaker: 'fleurs' };
const CALLER_VOICE = { voice: 'alifthi', speaker: 'psd_M40' };
const CALLS = [
  { name: 'status', questions: ['سلام، می‌خواستم بدانم پرونده‌ام به کجا رسیده.'], expected: ['case_status'] },
  { name: 'complaint', questions: ['می‌خواهم از خدمات شما شکایت کنم.'], expected: ['create_case'] },
  { name: 'callback', questions: ['لطفاً فردا صبح با من تماس بگیرید.'], expected: ['callback'] },
  { name: 'operator', questions: ['سلام، صدای من را می‌شنوید؟', 'اپراتور'], expected: ['answer', 'handoff'] },
];

const tenantId = randomUUID();
const jobs = { stt: mkdtempSync(join(tmpdir(), 'lavin-stt-')), tts: mkdtempSync(join(tmpdir(), 'lavin-tts-')) };
const handoffs: HandoffRequest[] = [];
const turns: TurnReport[] = [];
const callerAudio = new Map<string, Buffer>();
let noticeMs = 0;
const running: { stop(): Promise<unknown> }[] = [];
let pool: pg.Pool;
let bot: VoiceBot;
let pbx: BotPbx;

async function startGateway() {
  const issuer = await createTestIssuer();
  const database = await startLavinDatabase();
  running.push(database.container);
  const matrix = parseMatrix(await readFile(join(REPO, 'docs/security/permission-matrix.csv'), 'utf8'));
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  pool = new pg.Pool({ ...database.app, max: 4 });
  await pool.query(`INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'voice', 'تماس')`, [tenantId]);
  await syncDefinitions(pool, CATALOG);
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id, activated_at)
     VALUES ('ai.stt_minutes_per_month', $1, 'prod', '600', 1, 'active', $2, now())`,
    [tenantId, randomUUID()],
  );
  const app = buildServer({
    pool,
    verify: serviceTokenVerifier({ issuer: issuer.issuer, jwksUrl: 'http://unused.test' }, async () => issuer.publicKey),
    ollama: ollamaDriver({ baseUrl: OLLAMA_URL }),
    stt: { jobsDir: jobs.stt, maxSeconds: 60, pollMs: 20 },
  });
  running.push({ stop: () => app.close() });
  const token = await issuer.token('service-account-lavin-voice-bot', { tenant_id: tenantId, azp: 'lavin-voice-bot', principal_type: 'service' });
  return { baseUrl: await app.listen({ host: '127.0.0.1', port: 0 }), token: async () => token };
}

beforeAll(async () => {
  const [gateway, stt, tts] = await Promise.all([startGateway(), startStt({ repo: REPO, jobsDir: jobs.stt }), startTts({ repo: REPO, jobsDir: jobs.tts })]);
  running.push(stt as StartedTestContainer, tts as StartedTestContainer);
  const speech = gatewaySpeech(gateway, { jobsDir: jobs.tts });
  for await (const part of speech.reply([{ role: 'user', content: 'سلام' }])) void part; // loads the model
  await speech.transcribe(Buffer.alloc(16_000)); // first STT job
  for (const question of CALLS.flatMap((call) => call.questions)) {
    callerAudio.set(question, await synthesize({ jobsDir: jobs.tts, ...CALLER_VOICE }, question));
  }
  noticeMs = (await speech.synthesize(DEFAULT_CONSENT, BOT_VOICE)).length / 16;
  bot = await startVoiceBot({
    speech,
    calls: openGate(),
    // The PoC measures turns and the hand-off only: a tool the model picks hands off, as before T-560.
    tools: {
      caseStatus: () => Promise.reject(new Error('no API in the PoC')),
      createCase: () => Promise.reject(new Error('no API in the PoC')),
      callback: () => Promise.reject(new Error('no API in the PoC')),
    },
    handoff: async (request) => {
      handoffs.push(request);
      await pbx.handoff(request);
    },
    onTurn: (report) => turns.push(report),
    onError: (error) => console.error('voice-bot', error),
  });
  pbx = await startBotPbx(bot.port);
}, 1_800_000);

afterAll(async () => {
  await pbx?.stop();
  await bot?.close();
  await pool?.end();
  await Promise.all(running.map((item) => item.stop()));
  for (const dir of Object.values(jobs)) rmSync(dir, { recursive: true, force: true });
});

async function runCall(call: (typeof CALLS)[number], round: number) {
  const before = { handoffs: handoffs.length, invites: await agentInvites(pbx), turns: turns.length };
  const audio: Record<string, Buffer> = {};
  const steps: Parameters<typeof placeCall>[1]['steps'] = [{ pauseMs: noticeMs + 500 }];
  call.questions.forEach((question, index) => {
    const pcm = callerAudio.get(question) ?? Buffer.alloc(0);
    audio[`q${index}`] = pcm;
    steps.push({ play: `q${index}` }, { pauseMs: pcm.length / 16 + 2_000 + REPLY_WAIT_MS });
  });
  await placeCall(pbx, { name: `${call.name}-${round}`, audio, steps });
  // A call the bot never hands off is recorded, not thrown, so the report shows its turns.
  const callMs = steps.reduce((total, step) => total + ('pauseMs' in step ? step.pauseMs : 0), 0);
  const handoff = await waitFor(() => handoffs[before.handoffs], callMs + 60_000).catch(() => undefined);
  const rang = handoff ? await waitFor(async () => ((await agentInvites(pbx)) > before.invites ? agentInvites(pbx) : undefined), 30_000) : before.invites;
  await sleep(1_000);
  const said = turns.slice(before.turns);
  return { call: call.name, round, reason: handoff?.reason ?? 'none', rang: rang - before.invites, turns: said.map((turn, index) => ({ ...turn, expected: call.expected[index] })) };
}

const percentile = (values: number[], share: number) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)] ?? 0) : null;
};
const spread = (values: (number | undefined)[]) => {
  const known = values.filter((value): value is number => value !== undefined);
  return { p50: percentile(known, 0.5), p95: percentile(known, 0.95), count: known.length };
};

it('answers Persian callers on the test PBX and hands every call to agent 101 once', async () => {
  const calls = [];
  for (let round = 1; round <= ROUNDS; round += 1) for (const call of CALLS) calls.push(await runCall(call, round));
  const all = calls.flatMap((call) => call.turns);
  const report = {
    engine: ENGINE,
    ollama: OLLAMA_URL,
    voice: BOT_VOICE,
    first_audio_ms: spread(all.map((turn) => turn.firstAudioMs)),
    stt_ms: spread(all.map((turn) => turn.sttMs)),
    llm_first_ms: spread(all.map((turn) => turn.llmFirstMs)),
    actions_as_expected: `${all.filter((turn) => turn.action === turn.expected).length}/${all.length}`,
    calls,
  };
  mkdirSync(join(REPO, 'infra/compose/voice-bot-poc'), { recursive: true });
  writeFileSync(join(REPO, `infra/compose/voice-bot-poc/${ENGINE}.json`), JSON.stringify(report, null, 1));
  console.info(JSON.stringify({ ...report, calls: undefined }));
  expect(calls.map((call) => call.rang)).toEqual(calls.map(() => 1));
});
