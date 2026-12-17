import { describe, expect, it, vi } from 'vitest';
import { frame, frameReader, KIND, uniqueIdOf, uuidText } from './audiosocket.ts';
import { upsample, wav, wavSamples } from './audio.ts';
import { actionOf, asksForPerson, cutSentences } from './brain.ts';
import { endpointer, rms } from './endpointing.ts';

const tone = (level: number) => {
  const pcm = Buffer.alloc(320);
  for (let index = 0; index < 160; index += 1) pcm.writeInt16LE(index % 2 ? level : -level, index * 2);
  return pcm;
};

describe('AudioSocket frames', () => {
  it('reads frames split across chunks and joined in one', () => {
    const frames: { kind: number; size: number }[] = [];
    const read = frameReader((part) => frames.push({ kind: part.kind, size: part.payload.length }));
    const stream = Buffer.concat([frame(KIND.uuid, Buffer.alloc(16)), frame(KIND.audio, tone(100)), frame(KIND.hangup)]);
    read(stream.subarray(0, 5));
    read(stream.subarray(5, 200));
    read(stream.subarray(200));
    expect(frames).toEqual([
      { kind: KIND.uuid, size: 16 },
      { kind: KIND.audio, size: 320 },
      { kind: KIND.hangup, size: 0 },
    ]);
  });

  it('formats the UUID and recovers the packed channel unique id', () => {
    const uuid = uuidText(Buffer.from('17344494500000000000000000000012', 'hex'));
    expect(uuid).toBe('17344494-5000-0000-0000-000000000012');
    expect(uniqueIdOf(uuid)).toBe('1734449450.12');
    expect(uniqueIdOf('40325ec2-5efd-4bd3-805f-53576e581d13')).toBeUndefined();
  });
});

describe('endpointing', () => {
  it('ends a turn after 400 ms of silence and reports speech once for barge-in', () => {
    const turns: { bytes: number; endedAt: number }[] = [];
    let speech = 0;
    const listen = endpointer({}, {
      onSpeech: () => (speech += 1),
      onTurn: (pcm, endedAt) => turns.push({ bytes: pcm.length, endedAt }),
    });
    let at = 0;
    const feed = (pcm: Buffer, count: number) => {
      for (let index = 0; index < count; index += 1, at += 20) listen.push(pcm, at);
    };
    feed(tone(0), 15); // silence: only the last 10 frames stay as pre-roll
    feed(tone(3000), 25); // 500 ms of speech
    feed(tone(0), 19);
    expect(turns).toEqual([]);
    feed(tone(0), 1);
    expect(speech).toBe(1);
    expect(turns).toEqual([{ bytes: (10 + 25 + 20) * 320, endedAt: 15 * 20 + 25 * 20 }]);
  });

  it('ends a turn when no frame arrives for 400 ms after speech (a phone in DTX)', () => {
    vi.useFakeTimers();
    try {
      const turns: { bytes: number; endedAt: number }[] = [];
      const listen = endpointer({}, {
        onSpeech: () => undefined,
        onTurn: (pcm, endedAt) => turns.push({ bytes: pcm.length, endedAt }),
      });
      for (let index = 0; index < 15; index += 1) listen.push(tone(3000), index * 20);
      vi.advanceTimersByTime(399);
      expect(turns).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(turns).toEqual([{ bytes: 15 * 320, endedAt: 300 }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores a click shorter than 200 ms', () => {
    const turns: Buffer[] = [];
    const listen = endpointer({}, { onSpeech: () => undefined, onTurn: (pcm) => turns.push(pcm) });
    for (let index = 0; index < 5; index += 1) listen.push(tone(3000), index * 20);
    for (let index = 5; index < 40; index += 1) listen.push(tone(0), index * 20);
    listen.stop();
    expect(turns).toEqual([]);
    expect(rms(tone(3000))).toBe(3000);
  });
});

describe('model reply', () => {
  it('cuts finished Persian sentences and keeps the rest', () => {
    expect(cutSentences('سلام. پرونده شما در حال بررسی است؟ و')).toEqual({
      sentences: ['سلام.', 'پرونده شما در حال بررسی است؟'],
      rest: ' و',
    });
    expect(cutSentences('شماره ۱۲.۵ است\nبعدی')).toEqual({ sentences: ['شماره ۱۲.۵ است'], rest: 'بعدی' });
  });

  it('reads the action line and falls back to a plain answer', () => {
    expect(actionOf(' handoff ')).toBe('handoff');
    expect(actionOf('Case_Status:')).toBe('case_status');
    expect(actionOf('سلام')).toBe('answer');
  });

  it('sends a short turn that sounds like «اپراتور» or «کارشناس» to a person', () => {
    for (const heard of ['اپراتور', 'ایپراتور', 'اوکراتو', 'اپراتور.', 'كارشناس لطفاً', 'کارشناسی']) {
      expect(asksForPerson(heard), heard).toBe(true);
    }
    const others = ['سلام', 'بله', 'نه', 'آره', 'الو', 'ممنون', 'مرسی', 'خداحافظ', 'پرونده', 'شکایت', 'کارت', 'تماس بگیرید', ''];
    for (const heard of [...others, 'می‌خواهم با اپراتور صحبت کنم']) expect(asksForPerson(heard), heard).toBe(false);
  });
});

describe('audio', () => {
  it('upsamples 8 kHz to 16 kHz and round-trips a WAV file', () => {
    const pcm = Buffer.alloc(4);
    pcm.writeInt16LE(100, 0);
    pcm.writeInt16LE(300, 2);
    const up = upsample(pcm);
    expect([0, 2, 4, 6].map((offset) => up.readInt16LE(offset))).toEqual([100, 200, 300, 300]);
    expect(wavSamples(wav(up, 16000))).toEqual({ rate: 16000, pcm: up });
    expect(wavSamples(Buffer.from('not a wav file at all'))).toBeUndefined();
  });
});
