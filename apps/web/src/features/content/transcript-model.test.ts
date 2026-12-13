import { describe, expect, it } from 'vitest';
import type { Block } from './draft-model.ts';
import { nextOffset, scriptLines } from './teleprompter-model.ts';
import {
  appendSegment,
  clock,
  directionOf,
  savedSegments,
  segmentsValid,
} from './transcript-model.ts';

const segments = [
  { start: 0, end: 2.5, text: 'سلام', confidence: 0.9 },
  { start: 3, end: 6, text: ' خوش آمدید ' },
];

describe('transcript model', () => {
  it('accepts ordered, timed, non-empty segments only', () => {
    expect(segmentsValid(segments)).toBe(true);
    expect(segmentsValid([])).toBe(false);
    expect(segmentsValid([{ start: 0, end: 1, text: '  ' }])).toBe(false);
    expect(segmentsValid([{ start: 2, end: 1, text: 'a' }])).toBe(false);
    expect(segmentsValid([...segments].reverse())).toBe(false);
    expect(segmentsValid([{ start: Number.NaN, end: 1, text: 'a' }])).toBe(false);
  });

  it('saves times and trimmed text without the machine confidence', () => {
    expect(savedSegments(segments)).toEqual([
      { start: 0, end: 2.5, text: 'سلام' },
      { start: 3, end: 6, text: 'خوش آمدید' },
    ]);
  });

  it('adds a segment after the last one and reads times as m:ss.s', () => {
    expect(appendSegment(segments).at(-1)).toEqual({ start: 6, end: 9, text: '' });
    expect(appendSegment([])).toEqual([{ start: 0, end: 3, text: '' }]);
    expect(clock(75.25)).toBe('1:15.3');
    expect(clock(4)).toBe('0:04.0');
  });

  it('writes Persian and Arabic right to left', () => {
    expect([directionOf('fa'), directionOf('ar'), directionOf('en')]).toEqual([
      'rtl',
      'rtl',
      'ltr',
    ]);
  });
});

describe('teleprompter model', () => {
  const block = (type: Block['type'], text: string): Block => ({
    type,
    dir: 'auto',
    text,
    asset_id: null,
  });

  it('reads every text block, one list item per line, and skips images', () => {
    const blocks = [block('heading', 'معرفی'), block('list', 'یک\n\nدو'), block('image', 'x')];
    expect(scriptLines(blocks)).toEqual(['معرفی', 'یک', 'دو']);
  });

  it('scrolls by lines per second of the font size and stops at the end', () => {
    const at = nextOffset(0, { speed: 1, fontSize: 50, elapsedMs: 500, max: 1000 });
    expect(at).toBeCloseTo(40, 5);
    expect(nextOffset(990, { speed: 1, fontSize: 50, elapsedMs: 1000, max: 1000 })).toBe(1000);
    expect(nextOffset(10, { speed: 0, fontSize: 50, elapsedMs: 1000, max: 1000 })).toBe(10);
  });
});
