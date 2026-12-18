// The bot over a local TCP connection that speaks AudioSocket like Asterisk does: the gateway's
// answer when the call arrives (T-558), key 0 (sent by Asterisk versions whose AudioSocket passes
// DTMF), a hand-off the PBX carries out (T-559), barge-in, and a silence frame a second while nobody
// talks (T-561). Silence frames have level 0; the bot's words are louder.
import { connect } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { frame, frameReader, KIND } from './audiosocket.ts';
import { type CallGate, type HandoffRequest, startVoiceBot, type VoiceBot } from './index.ts';
import { DEFAULT_CONSENT, openGate } from './test-support/gate.ts';
import { tone } from './test-support/rtp.ts';

let bot: VoiceBot | undefined;
afterEach(async () => {
  await bot?.close();
  bot = undefined;
});

const CONSENT_LEVEL = 1_111;
const UUID = Buffer.from('17344494500000000000000000000012', 'hex');

function peak(pcm: Buffer) {
  let highest = 0;
  for (let offset = 0; offset < pcm.length; offset += 2) highest = Math.max(highest, Math.abs(pcm.readInt16LE(offset)));
  return highest;
}

interface Heard {
  handoffs: HandoffRequest[];
  transcribed: number;
  /** Date.now() when the last hand-off was asked for. */
  handedAt?: number;
}

interface CallOptions {
  calls?: CallGate;
  noticeMs?: number;
  /** How long the consent notice takes to synthesise. */
  consentDelayMs?: number;
  noInputMs?: number;
  /** The API accepted the hand-off: the PBX will take the call. */
  accepted?: boolean;
  handoffWaitMs?: number;
}

async function callBot(heard: Heard, options: CallOptions = {}) {
  bot = await startVoiceBot({
    speech: {
      transcribe: async () => {
        heard.transcribed += 1;
        return '';
      },
      reply: async function* () {
        yield { action: 'answer' as const };
      },
      synthesize: async (text) => {
        if (text !== DEFAULT_CONSENT) return tone(200);
        await sleep(options.consentDelayMs ?? 0);
        return tone(options.noticeMs ?? 300, CONSENT_LEVEL);
      },
    },
    calls: options.calls ?? openGate(),
    tools: { caseStatus: async () => [], createCase: async () => 1, callback: async () => undefined },
    ...(options.noInputMs ? { noInputMs: options.noInputMs } : {}),
    ...(options.handoffWaitMs ? { handoffWaitMs: options.handoffWaitMs } : {}),
    handoff: async (request) => {
      heard.handoffs.push(request);
      heard.handedAt = Date.now();
      return options.accepted;
    },
  });
  const socket = connect(bot.port, '127.0.0.1');
  const received: { at: number; level: number }[] = [];
  socket.on('data', frameReader((part) => {
    if (part.kind === KIND.audio) received.push({ at: Date.now(), level: peak(part.payload) });
  }));
  await new Promise((resolve) => socket.once('connect', resolve));
  socket.write(frame(KIND.uuid, UUID));
  return { socket, received };
}

async function speak(socket: ReturnType<typeof connect>, ms: number) {
  const speech = tone(ms, 8_000);
  for (let offset = 0; offset < speech.length; offset += 320) {
    socket.write(frame(KIND.audio, speech.subarray(offset, offset + 320)));
    await sleep(20);
  }
}

const until = async (done: () => boolean) => {
  for (let wait = 0; wait < 50 && !done(); wait += 1) await sleep(100);
};

describe('bot call', () => {
  it('plays the consent notice it was given first and reports the end of the call', async () => {
    const heard: Heard = { handoffs: [], transcribed: 0 };
    const ended: string[] = [];
    const { socket, received } = await callBot(heard, { calls: openGate(ended) });
    await until(() => received.length > 5);
    expect(received[0]?.level).toBeGreaterThan(CONSENT_LEVEL - 50);
    expect(received[0]?.level).toBeLessThanOrEqual(CONSENT_LEVEL);
    socket.destroy();
    await until(() => ended.length > 0);
    expect(ended).toEqual(['call-1']);
  });

  it('reports the end of a call the caller left before the gateway answered', async () => {
    const ended: string[] = [];
    const open = openGate(ended);
    const calls: CallGate = {
      start: async () => {
        await sleep(300);
        return await open.start();
      },
      end: open.end,
    };
    const { socket, received } = await callBot({ handoffs: [], transcribed: 0 }, { calls });
    await sleep(50);
    socket.destroy();
    await until(() => ended.length > 0);
    expect({ ended, audio: received.length }).toEqual({ ended: ['call-1'], audio: 0 });
  });

  it('hands a refused call to a person at once: no word, no listening', async () => {
    const heard: Heard = { handoffs: [], transcribed: 0 };
    let ends = 0;
    const calls: CallGate = {
      start: async () => ({ refused: 'FEATURE_DISABLED' }),
      end: async () => {
        ends += 1;
      },
    };
    const { socket, received } = await callBot(heard, { calls });
    const closed = new Promise((resolve) => socket.once('close', resolve));
    await speak(socket, 300);
    await sleep(600);
    await closed;
    expect(heard.handoffs).toEqual([
      { call: '17344494-5000-0000-0000-000000000012', uniqueId: '1734449450.12', reason: 'refused', lines: [] },
    ]);
    expect({ audio: received.length, transcribed: heard.transcribed, ends }).toEqual({ audio: 0, transcribed: 0, ends: 0 });
  });

  it('hands off without a word when the gateway cannot be asked', async () => {
    const heard: Heard = { handoffs: [], transcribed: 0 };
    const calls: CallGate = {
      start: async () => {
        throw new Error('voice call 503');
      },
      end: async () => undefined,
    };
    const { received } = await callBot(heard, { calls });
    await until(() => heard.handoffs.length > 0);
    await sleep(300);
    expect(heard.handoffs.map((handoff) => handoff.reason)).toEqual(['error']);
    expect(received).toEqual([]);
  });

  it('does not listen before the consent notice is ready', async () => {
    const heard: Heard = { handoffs: [], transcribed: 0 };
    const { socket, received } = await callBot(heard, { consentDelayMs: 800 });
    await speak(socket, 400);
    await until(() => received.length > 0);
    await sleep(800);
    socket.destroy();
    expect(received.find(({ level }) => level > 0)?.level).toBeGreaterThan(CONSENT_LEVEL - 50);
    expect(heard.transcribed).toBe(0);
  });

  it('hands off when the call reaches its time limit', async () => {
    const heard: Heard = { handoffs: [], transcribed: 0 };
    await callBot(heard, { calls: openGate([], 1) });
    await until(() => heard.handoffs.length > 0);
    expect(heard.handoffs.map((handoff) => handoff.reason)).toEqual(['time']);
  });

  it('treats a silent line as unclear: one prompt, then a person', async () => {
    const heard: Heard = { handoffs: [], transcribed: 0 };
    const { received } = await callBot(heard, { noInputMs: 1_000 });
    await until(() => heard.handoffs.length > 0);
    expect(heard.handoffs.map((handoff) => handoff.reason)).toEqual(['unclear']);
    expect(heard.transcribed).toBe(0);
    // The notice, the «unclear» prompt and the hand-off sentence: one 300 ms and two 200 ms tones.
    expect(received.filter(({ level }) => level > CONSENT_LEVEL).length).toBe(20);
  });

  it('hands off on key 0 with the channel id from the UUID', async () => {
    const heard: Heard = { handoffs: [], transcribed: 0 };
    const { socket } = await callBot(heard);
    await sleep(100);
    socket.write(frame(KIND.dtmf, Buffer.from('0', 'ascii')));
    await until(() => heard.handoffs.length > 0);
    socket.destroy();
    expect(heard.handoffs).toEqual([
      { call: '17344494-5000-0000-0000-000000000012', uniqueId: '1734449450.12', reason: 'dtmf', lines: [] },
    ]);
  });

  it('leaves the AudioSocket to the PBX after an accepted hand-off, at most handoffWaitMs', async () => {
    const heard: Heard = { handoffs: [], transcribed: 0 };
    const { socket } = await callBot(heard, { accepted: true, handoffWaitMs: 1_500 });
    let closedAt = 0;
    socket.once('close', () => {
      closedAt = Date.now();
    });
    await sleep(100);
    socket.write(frame(KIND.dtmf, Buffer.from('0', 'ascii')));
    await until(() => heard.handoffs.length > 0);
    await sleep(1_000);
    expect(closedAt).toBe(0);
    await until(() => closedAt > 0);
    // Measured from the hand-off itself, not from the 100 ms poll that saw it (CI got 1399 of 1400).
    expect(closedAt - (heard.handedAt ?? 0)).toBeGreaterThanOrEqual(1_450);
  });

  it('stops the notice when the caller talks over it', async () => {
    const { socket, received } = await callBot({ handoffs: [], transcribed: 0 }, { noticeMs: 5_000 });
    await sleep(500);
    await speak(socket, 300);
    const stoppedAt = Date.now();
    await sleep(600);
    socket.destroy();
    expect(received.length).toBeGreaterThan(20);
    // The turn that follows (DTX timer) may already answer; the notice itself must have stopped.
    expect(received.filter(({ at, level }) => level > 0 && level <= CONSENT_LEVEL && at > stoppedAt + 100)).toEqual([]);
  });

  it('sends a silence frame a second while nobody talks, so the edge keeps the call', async () => {
    const { socket, received } = await callBot({ handoffs: [], transcribed: 0 }, { noInputMs: 60_000 });
    await sleep(3_200);
    socket.destroy();
    expect(received.filter(({ level }) => level === 0).length).toBeGreaterThanOrEqual(2);
    const gaps = received.slice(1).map(({ at }, index) => at - (received[index]?.at ?? at));
    expect(Math.max(...gaps)).toBeLessThan(1_500);
  });
});
