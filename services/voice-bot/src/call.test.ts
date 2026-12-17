// The bot over a local TCP connection that speaks AudioSocket like Asterisk does: key 0 (sent by
// Asterisk versions whose AudioSocket passes DTMF) and barge-in.
import { connect } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { frame, frameReader, KIND } from './audiosocket.ts';
import { type HandoffRequest, startVoiceBot, type VoiceBot } from './index.ts';
import { tone } from './test-support/rtp.ts';

let bot: VoiceBot | undefined;
afterEach(async () => {
  await bot?.close();
  bot = undefined;
});

async function callBot(handoffs: HandoffRequest[], noticeMs: number) {
  bot = await startVoiceBot({
    speech: {
      transcribe: async () => '',
      reply: async function* () {
        yield { action: 'answer' as const };
      },
      synthesize: async (text) => tone(text.length > 80 ? noticeMs : 200),
    },
    handoff: async (request) => {
      handoffs.push(request);
    },
  });
  const socket = connect(bot.port, '127.0.0.1');
  const received: number[] = [];
  socket.on('data', frameReader((part) => part.kind === KIND.audio && received.push(Date.now())));
  await new Promise((resolve) => socket.once('connect', resolve));
  socket.write(frame(KIND.uuid, Buffer.from('17344494500000000000000000000012', 'hex')));
  return { socket, received };
}

describe('bot call', () => {
  it('hands off on key 0 with the channel id from the UUID', async () => {
    const handoffs: HandoffRequest[] = [];
    const { socket } = await callBot(handoffs, 300);
    socket.write(frame(KIND.dtmf, Buffer.from('0', 'ascii')));
    for (let wait = 0; wait < 50 && handoffs.length === 0; wait += 1) await sleep(100);
    socket.destroy();
    expect(handoffs).toEqual([
      { call: '17344494-5000-0000-0000-000000000012', uniqueId: '1734449450.12', reason: 'dtmf', lines: [] },
    ]);
  });

  it('stops the notice when the caller talks over it', async () => {
    const { socket, received } = await callBot([], 5_000);
    await sleep(500);
    const speech = tone(300, 8_000);
    for (let offset = 0; offset < speech.length; offset += 320) {
      socket.write(frame(KIND.audio, speech.subarray(offset, offset + 320)));
      await sleep(20);
    }
    const stoppedAt = Date.now();
    await sleep(600);
    socket.destroy();
    expect(received.length).toBeGreaterThan(20);
    expect(received.filter((at) => at > stoppedAt + 100)).toEqual([]);
  });
});
