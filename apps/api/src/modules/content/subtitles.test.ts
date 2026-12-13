import { describe, expect, it } from 'vitest';
import { MAX_LINE, cuesOf, marked, toSrt, toVtt, wrap } from './subtitles.ts';

const RLM = '\u200F';
const long =
  'امروز دربارهٔ مدیریت ارتباط با مشتری در لاوین صحبت می‌کنیم و نشان می‌دهیم که چطور ' +
  'فروشندگان می‌توانند پیگیری‌ها را زمان‌بندی کنند و گزارش هفتگی بگیرند.';

describe('wrap', () => {
  it('breaks between words and keeps every line within the limit', () => {
    const lines = wrap(long);
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(MAX_LINE);
    expect(lines.join(' ')).toBe(long);
  });
});

describe('cuesOf', () => {
  it('splits a long segment into cues of at most two lines inside its time span', () => {
    const cues = cuesOf([{ start: 2, end: 14, text: long }]);
    expect(cues.length).toBeGreaterThan(1);
    expect(cues[0]?.start).toBe(2);
    expect(cues.at(-1)?.end).toBe(14);
    for (const [index, cue] of cues.entries()) {
      expect(cue.lines.length).toBeLessThanOrEqual(2);
      expect(cue.end).toBeGreaterThan(cue.start);
      if (index > 0) expect(cue.start).toBe(cues[index - 1]?.end);
    }
  });

  it('keeps a short segment as one cue with its own times', () => {
    expect(cuesOf([{ start: 0.5, end: 1.25, text: 'سلام' }])).toEqual([
      { start: 0.5, end: 1.25, lines: ['سلام'] },
    ]);
  });
});

describe('marked', () => {
  it('wraps a right-to-left line in RLM and leaves a Latin line of an English transcript alone', () => {
    expect(marked('سلام Lavin!', 'en')).toBe(`${RLM}سلام Lavin!${RLM}`);
    expect(marked('Lavin CRM', 'en')).toBe('Lavin CRM');
    expect(marked('۱۲ «فروش»', 'en')).toBe(`${RLM}۱۲ «فروش»${RLM}`);
  });

  it('marks every line of a Persian transcript, also one that starts with a Latin word', () => {
    expect(marked('Lavin CRM — پایان', 'fa')).toBe(`${RLM}Lavin CRM — پایان${RLM}`);
    expect(marked('CRM', 'fa')).toBe(`${RLM}CRM${RLM}`);
  });
});

describe('toSrt and toVtt', () => {
  const segments = [
    { start: 0, end: 1.5, text: 'سلام' },
    { start: 3661.25, end: 3662, text: 'Lavin' },
  ];

  it('numbers SRT cues and uses a comma before the milliseconds', () => {
    expect(toSrt(segments, 'en')).toBe(
      `1\n00:00:00,000 --> 00:00:01,500\n${RLM}سلام${RLM}\n\n` +
        `2\n01:01:01,250 --> 01:01:02,000\nLavin\n`,
    );
  });

  it('starts WebVTT with its header and uses a dot before the milliseconds', () => {
    expect(toVtt(segments, 'en')).toBe(
      `WEBVTT\n\n00:00:00.000 --> 00:00:01.500\n${RLM}سلام${RLM}\n\n` +
        `01:01:01.250 --> 01:01:02.000\nLavin\n`,
    );
  });

  it('escapes markup in WebVTT and the time arrow in SRT', () => {
    const text = [{ start: 0, end: 1, text: 'a<b & c --> d' }];
    expect(toVtt(text, 'en')).toBe(
      'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\na&lt;b &amp; c --&gt; d\n',
    );
    expect(toSrt(text, 'en')).toBe('1\n00:00:00,000 --> 00:00:01,000\na<b & c → d\n');
  });
});
