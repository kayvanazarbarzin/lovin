// The bot's data tools in a call (T-560) over a local AudioSocket connection, with the transcripts,
// the model's actions and the API's tools scripted: case status is told from the template; a case or
// a callback is read back and made only on «بله»; «نه» makes nothing; an answer that is neither is
// asked again (the fixed «yes or no» prompt); a refused tool hands off with the tool as the reason.
import { connect, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { FRAME_BYTES, frame, KIND } from './audiosocket.ts';
import { answerOf, type Action, type BotTools, type HandoffRequest, startVoiceBot, type VoiceBot } from './index.ts';
import { DEFAULT_CONSENT, openGate } from './test-support/gate.ts';
import { tone } from './test-support/rtp.ts';

let bot: VoiceBot | undefined;
let caller: Socket | undefined;
afterEach(async () => {
  caller?.destroy();
  await bot?.close();
  bot = undefined;
});

const UUID = Buffer.from('17344494500000000000000000000012', 'hex');
const CHANNEL = '1734449450.12';
const MORE = 'کار دیگری هست که برایتان انجام دهم؟';

interface Script {
  transcripts: string[];
  actions: Action[];
  /** The API refuses every tool (no contact, among others). */
  refuse?: boolean;
  maxTurns?: number;
}

async function callWithTools(script: Script) {
  const heard = {
    said: [] as string[],
    made: [] as unknown[][],
    handoffs: [] as HandoffRequest[],
    turns: 0,
    /** The bytes the caller got, also when a hand-off is asked for. */
    bytesAtHandoff: [] as number[],
    bytes: 0,
  };
  const gate = openGate();
  const act = async <T>(made: unknown[], value: T) => {
    heard.made.push(made);
    if (script.refuse) throw new Error('case-status refused: 409 NO_CONTACT');
    return value;
  };
  const tools: BotTools = {
    caseStatus: (channel) => act(['case_status', channel], [{ number: 1042, status: 'investigating' }]),
    createCase: (channel, subject) => act(['create_case', channel, subject], 77),
    callback: (channel, lines) => act(['callback', channel, lines.map(({ content }) => content)], undefined),
  };
  bot = await startVoiceBot({
    speech: {
      transcribe: async () => script.transcripts.shift() ?? '',
      reply: async function* () {
        yield { action: script.actions.shift() ?? 'answer' };
      },
      synthesize: async (text) => {
        if (text !== DEFAULT_CONSENT) heard.said.push(text);
        return tone(100);
      },
    },
    calls: { ...gate, start: async () => ({ ...(await gate.start()), ...(script.maxTurns && { maxTurns: script.maxTurns }) }) },
    tools,
    handoff: async (request) => {
      heard.handoffs.push(request);
      heard.bytesAtHandoff.push(heard.bytes);
      return false;
    },
    onTurn: () => {
      heard.turns += 1;
    },
  });
  // The fixed sentences were synthesised at start (and are kept): only the call's own are heard here.
  heard.said.length = 0;
  const socket = connect(bot.port, '127.0.0.1');
  caller = socket;
  socket.on('data', (chunk: Buffer) => {
    heard.bytes += chunk.length;
  });
  await new Promise((resolve) => socket.once('connect', resolve));
  socket.write(frame(KIND.uuid, UUID));
  await sleep(500);
  return { socket, heard };
}

/** One caller turn: speech, then the bot's answer to it. */
async function turn(call: Awaited<ReturnType<typeof callWithTools>>) {
  const before = call.heard.turns;
  const speech = tone(400, 8_000);
  for (let offset = 0; offset < speech.length; offset += 320) {
    call.socket.write(frame(KIND.audio, speech.subarray(offset, offset + 320)));
    await sleep(20);
  }
  for (let wait = 0; wait < 50 && call.heard.turns === before; wait += 1) await sleep(100);
  await sleep(200);
}

describe('bot data tools', { timeout: 30_000 }, () => {
  it("tells the caller's cases from the template and goes on listening", async () => {
    const call = await callWithTools({ transcripts: ['پرونده من به کجا رسید؟'], actions: ['case_status'] });
    await turn(call);
    expect(call.heard.made).toEqual([['case_status', CHANNEL]]);
    expect(call.heard.said).toEqual([`پرونده شماره ۱۰۴۲ شما: در حال بررسی. ${MORE}`]);
    expect(call.heard.handoffs).toEqual([]);
  });

  it('reads a case back and opens it only on «بله»', async () => {
    const subject = 'بسته‌ام دیر رسید و می‌خواهم شکایت کنم';
    const call = await callWithTools({ transcripts: [subject, 'بله، درسته'], actions: ['create_case'] });
    await turn(call);
    expect(call.heard.made).toEqual([]);
    expect(call.heard.said).toEqual([`برای شما پرونده‌ای با این موضوع ثبت کنم: «${subject}»؟ لطفاً بگویید بله یا نه.`]);
    await turn(call);
    expect(call.heard.made).toEqual([['create_case', CHANNEL, subject]]);
    expect(call.heard.said.at(-1)).toBe(`پرونده شما با شماره ۷۷ ثبت شد. ${MORE}`);
    expect(call.heard.handoffs).toEqual([]);
  });

  it('makes nothing on «نه»', async () => {
    const call = await callWithTools({ transcripts: ['با من تماس بگیرید', 'نه، لازم نیست'], actions: ['callback'] });
    await turn(call);
    await turn(call);
    expect(call.heard.made).toEqual([]);
    expect(call.heard.said.at(-1)).toBe(`باشد، چیزی ثبت نکردم. ${MORE}`);
  });

  it('asks again on an answer that is neither, then makes the callback with the turns', async () => {
    const call = await callWithTools({
      transcripts: ['با من تماس بگیرید', 'فردا صبح', 'آره'],
      actions: ['callback'],
    });
    await turn(call);
    await turn(call);
    expect({ made: call.heard.made, handoffs: call.heard.handoffs }).toEqual({ made: [], handoffs: [] });
    await turn(call);
    expect(call.heard.made).toEqual([
      [
        'callback',
        CHANNEL,
        [
          'با من تماس بگیرید',
          'برایتان درخواست تماس برگشتی ثبت کنم تا همکاران ما با شما تماس بگیرند؟ لطفاً بگویید بله یا نه.',
          'فردا صبح',
          'آره',
        ],
      ],
    ]);
    expect(call.heard.handoffs).toEqual([]);
  });

  it('hands off with the tool as the reason when the API refuses it', async () => {
    const status = await callWithTools({ transcripts: ['پرونده‌ام چه شد'], actions: ['case_status'], refuse: true });
    await turn(status);
    expect(status.heard.handoffs.map(({ reason }) => reason)).toEqual(['case_status']);
    status.socket.destroy();
    await bot?.close();
    const made = await callWithTools({ transcripts: ['شکایت از تأخیر', 'بله'], actions: ['create_case'], refuse: true });
    await turn(made);
    await turn(made);
    expect(made.heard.handoffs.map(({ reason }) => reason)).toEqual(['create_case']);
  });

  it.each(['اپراتور', 'حتما باید با اپراتور صحبت کنم'])(
    '«%s» during a read-back goes to a person and makes nothing',
    async (answer) => {
      const call = await callWithTools({ transcripts: ['شکایت از تأخیر', answer], actions: ['create_case'] });
      await turn(call);
      await turn(call);
      expect(call.heard.made).toEqual([]);
      expect(call.heard.handoffs.map(({ reason }) => reason)).toEqual(['handoff']);
    },
  );

  it('on the last turn the result is heard to its end, without «anything else», then a person', async () => {
    const call = await callWithTools({ transcripts: ['شکایت از تأخیر', 'بله'], actions: ['create_case'], maxTurns: 1 });
    await turn(call);
    expect(call.heard.handoffs).toEqual([]);
    const before = call.heard.bytes;
    await turn(call);
    expect(call.heard.made).toEqual([['create_case', CHANNEL, 'شکایت از تأخیر']]);
    expect(call.heard.said.at(-1)).toBe('پرونده شما با شماره ۷۷ ثبت شد.');
    expect(call.heard.handoffs.map(({ reason }) => reason)).toEqual(['turns']);
    // The result's whole tone (100 ms = 5 frames) and the hand-off phrase's reached the caller first
    // (cut short, the result is one frame; keep-alive adds at most one a second).
    const frames = ((call.heard.bytesAtHandoff[0] ?? 0) - before) / (3 + FRAME_BYTES);
    expect(frames).toBeGreaterThanOrEqual(10);
  });
});

describe('answerOf', () => {
  it.each([
    ['بله', 'yes'],
    ['آره، درسته', 'yes'],
    ['بلی حتماً', 'yes'],
    ['نه', 'no'],
    ['نخیر، نمی‌خواهم', 'no'],
    ['لازم نیست', 'no'],
    ['بله لطفاً ثبت کنید', 'yes'],
    ['فردا صبح', undefined],
    ['درست متوجه نشدم', undefined],
    ['بله ولی اول بگویید پرونده قبلی‌ام چه شد', undefined],
    ['نه، بله', undefined],
    ['', undefined],
  ] as const)('%s → %s', (text, answer) => {
    expect(answerOf(text)).toBe(answer);
  });
});
