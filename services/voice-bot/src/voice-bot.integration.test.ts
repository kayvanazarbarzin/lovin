// @integration — the bot's call path on the test PBX without models (T-532, ADR-014): SIPp calls
// extension 6000, Asterisk streams the call to the bot over AudioSocket, the caller's speech (a
// tone, then the phone's silence) ends a turn, and the hand-off redirects the caller to agent 101,
// whose phone rings once. STT, the model and TTS are stand-ins here; poc.integration runs the real
// ones. Asterisk 20.9 does not pass DTMF to AudioSocket, so key 0 is covered in voice-bot.test.ts.
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type HandoffRequest, startVoiceBot, type TurnReport, type VoiceBot } from './index.ts';
import { agentInvites, placeCall, startBotPbx, waitFor, type BotPbx } from './test-support/pbx.ts';
import { tone } from './test-support/rtp.ts';

disableRyukOnWindows();

let bot: VoiceBot;
let pbx: BotPbx;
const handoffs: HandoffRequest[] = [];
const turns: TurnReport[] = [];

beforeAll(async () => {
  bot = await startVoiceBot({
    speech: {
      transcribe: async () => 'اپراتور',
      reply: async function* () {
        yield { action: 'handoff' as const };
      },
      synthesize: async () => tone(300),
    },
    handoff: async (request) => {
      handoffs.push(request);
      await pbx.handoff(request);
    },
    onTurn: (report) => turns.push(report),
  });
  pbx = await startBotPbx(bot.port);
}, 600_000);

afterAll(async () => {
  await pbx?.stop();
  await bot?.close();
});

describe('voice bot on the test PBX', () => {
  it('hears the caller, hands off on request and agent 101 rings once', async () => {
    await placeCall(pbx, {
      name: 'asks',
      audio: { speech: tone(1_200) },
      steps: [{ pauseMs: 1_500 }, { play: 'speech' }, { pauseMs: 30_000 }],
    });
    const handoff = await waitFor(() => handoffs[0], 60_000);
    expect(handoff.reason).toBe('handoff');
    expect(handoff.uniqueId).toMatch(/^\d{10}\.\d+$/);
    expect(handoff.lines).toEqual([{ role: 'user', content: 'اپراتور' }]);
    expect(await waitFor(async () => ((await agentInvites(pbx)) === 1 ? 1 : undefined), 15_000)).toBe(1);
    const report = await waitFor(() => turns[0], 5_000);
    expect(report).toMatchObject({ turn: 1, transcript: 'اپراتور', action: 'handoff' });
    expect(report.firstAudioMs).toBeGreaterThan(0);
  });
});
