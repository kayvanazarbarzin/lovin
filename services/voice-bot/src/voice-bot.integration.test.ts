// @integration — the bot's call path on the test PBX (T-532, T-558, ADR-014): SIPp calls extension
// 6000, Asterisk streams the call to the bot over AudioSocket, and the bot asks the AI gateway (in
// this process, on a migrated database) whether it may answer. A refused call (flag off, no bot
// minutes) goes to agent 101 at once, without a word and without STT. An allowed call plays the
// tenant's consent text first, hears the caller and hands off on request, also when the phone
// stops RTP after speaking (DTX); the gateway stores the call's length. STT, the model and TTS are
// stand-ins here; poc.integration runs the real ones. Asterisk 20.9 does not pass DTMF to
// AudioSocket, so key 0 is covered in call.test.ts.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gatewayCalls, type HandoffRequest, startVoiceBot, type TurnReport, type VoiceBot } from './index.ts';
import { startTestGateway, type TestGateway } from './test-support/gateway.ts';
import { agentInvites, placeCall, startBotPbx, waitFor, type BotPbx } from './test-support/pbx.ts';
import { tone } from './test-support/rtp.ts';

disableRyukOnWindows();
const REPO = resolve(import.meta.dirname, '../../..');
const CONSENT = 'این تماس را دستیار خودکار پاسخ می‌دهد؛ برای صحبت با کارشناس بگویید اپراتور.';
const sttJobs = mkdtempSync(join(tmpdir(), 'lavin-stt-'));
const tenants = { on: '', off: '', noMinutes: '' };
let current = '';
let gateway: TestGateway;
let bot: VoiceBot;
let pbx: BotPbx;
const heard = {
  handoffs: [] as HandoffRequest[],
  turns: [] as TurnReport[],
  said: [] as { text: string; speaker: string | undefined }[],
  transcribed: 0,
};

beforeAll(async () => {
  gateway = await startTestGateway(REPO, sttJobs);
  tenants.on = await gateway.addTenant({
    flag: true,
    botMinutes: 10,
    sttMinutes: 10,
    voice: { consent_text: CONSENT },
  });
  tenants.off = await gateway.addTenant({ flag: false, botMinutes: 10, sttMinutes: 10 });
  tenants.noMinutes = await gateway.addTenant({ flag: true, botMinutes: 0, sttMinutes: 10 });
  bot = await startVoiceBot({
    speech: {
      transcribe: async () => {
        heard.transcribed += 1;
        return 'اپراتور';
      },
      reply: async function* () {
        yield { action: 'handoff' as const };
      },
      synthesize: async (text, voice) => {
        heard.said.push({ text, speaker: voice.speaker });
        return tone(300);
      },
    },
    calls: gatewayCalls({ baseUrl: gateway.baseUrl, token: () => gateway.token(current) }),
    handoff: async (request) => {
      heard.handoffs.push(request);
      await pbx.handoff(request);
    },
    onTurn: (report) => heard.turns.push(report),
  });
  pbx = await startBotPbx(bot.port);
}, 600_000);

afterAll(async () => {
  await pbx?.stop();
  await bot?.close();
  await gateway?.stop();
  rmSync(sttJobs, { recursive: true, force: true });
});

/** One caller for `tenant`: waits for the hand-off and for agent 101's phone to ring once more. */
async function callAs(tenant: keyof typeof tenants, call: Parameters<typeof placeCall>[1]) {
  current = tenants[tenant];
  Object.assign(heard, { handoffs: [], turns: [], said: [], transcribed: 0 });
  const invites = await agentInvites(pbx);
  await placeCall(pbx, call);
  const handoff = await waitFor(() => heard.handoffs[0], 60_000);
  await waitFor(async () => ((await agentInvites(pbx)) === invites + 1 ? true : undefined), 15_000);
  return handoff;
}

const speaks = (name: string, after = 10_000) => ({
  name,
  audio: { speech: tone(1_200) },
  steps: [{ pauseMs: 1_500 }, { play: 'speech' }, { pauseMs: after }],
});

const callRows = async (tenantId: string) =>
  (await gateway.pool.query<{ seconds: number | null }>('SELECT seconds FROM aiml.voice_call WHERE tenant_id = $1', [tenantId]))
    .rows;

describe('voice bot on the test PBX', () => {
  it('hands a call to a person at once, without a word or STT, while the flag is off', async () => {
    const handoff = await callAs('off', speaks('off'));
    expect(handoff).toMatchObject({ reason: 'refused', lines: [] });
    expect({ said: heard.said, transcribed: heard.transcribed }).toEqual({ said: [], transcribed: 0 });
    expect(await callRows(tenants.off)).toEqual([]);
  });

  it('does the same when the tenant has no bot minutes', async () => {
    const handoff = await callAs('noMinutes', speaks('broke'));
    expect(handoff).toMatchObject({ reason: 'refused', lines: [] });
    expect({ said: heard.said, transcribed: heard.transcribed }).toEqual({ said: [], transcribed: 0 });
    expect(await callRows(tenants.noMinutes)).toEqual([]);
  });

  it('plays the consent text from settings first, hears the caller and hands off on request', async () => {
    const handoff = await callAs('on', speaks('asks', 30_000));
    expect(heard.said[0]).toEqual({ text: CONSENT, speaker: 'fleurs' });
    expect(handoff.reason).toBe('handoff');
    expect(handoff.uniqueId).toMatch(/^\d{10}\.\d+$/);
    expect(handoff.lines).toEqual([{ role: 'user', content: 'اپراتور' }]);
    expect(heard.turns[0]).toMatchObject({ turn: 1, transcript: 'اپراتور', action: 'handoff' });
    const [row] = await waitFor(async () => {
      const rows = await callRows(tenants.on);
      return rows[0]?.seconds === null ? undefined : rows;
    }, 10_000);
    expect(row?.seconds).toBeGreaterThan(0);
  });

  it('ends the turn when the phone sends no RTP after the caller speaks (DTX)', async () => {
    const handoff = await callAs('on', { ...speaks('dtx', 30_000), dtx: true });
    expect(handoff.reason).toBe('handoff');
    expect(heard.transcribed).toBe(1);
    // The bot's gap timer: 400 ms after the last frame, well inside the 2 s the task allows.
    expect(heard.turns[0]?.sttMs).toBeGreaterThan(300);
    expect(heard.turns[0]?.sttMs).toBeLessThan(2_000);
  });
});
