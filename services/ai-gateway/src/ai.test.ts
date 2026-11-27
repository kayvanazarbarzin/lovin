import { describe, expect, it } from 'vitest';
import {
  correct,
  cosine,
  percentile,
  persianRatio,
  recallAt,
  type Question,
} from './bench/score.ts';
import { splitNdjson, stripThinking } from './index.ts';

const question = (kind: Question['kind'], expect: string[]): Question => ({
  id: 1,
  kind,
  context: '',
  question: '',
  expect,
});

describe('Ollama stream parsing', () => {
  it('splits NDJSON and keeps the partial line', () => {
    const { chunks, rest } = splitNdjson(
      '{"message":{"content":"سل"}}\n{"message":{"content":"ام"},"done":true}\n{"mess',
    );
    expect(chunks.map((chunk) => chunk.message?.content).join('')).toBe('سلام');
    expect(rest).toBe('{"mess');
  });
  it('drops thinking blocks', () => {
    expect(stripThinking('<think>\nhmm\n</think>\n\nپاسخ: مشهد')).toBe('پاسخ: مشهد');
  });
});

describe('benchmark scoring', () => {
  it('matches facts across Persian digits, ZWNJ and spacing', () => {
    expect(correct(question('fact', ['1398']), 'در سال ۱۳۹۸ تأسیس شد.')).toBe(true);
    expect(correct(question('fact', ['سه‌شنبه']), 'روز سه شنبه')).toBe(true);
    expect(correct(question('fact', ['120']), 'قیمت ۱۲۰٬۰۰۰٬۰۰۰ تومان')).toBe(true);
    expect(correct(question('fact', ['مشهد']), 'تبریز')).toBe(false);
  });
  it('counts refusals only for unknown questions', () => {
    expect(correct(question('unknown', []), 'در متن نیامده است.')).toBe(true);
    expect(correct(question('unknown', []), 'قیمت ۵۰ میلیون است')).toBe(false);
  });
  it('measures Persian share, percentiles and retrieval recall', () => {
    expect(persianRatio('سلام Keycloak')).toBeCloseTo(4 / 12);
    expect(percentile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1);
    expect(
      recallAt(
        1,
        [
          [1, 0],
          [0, 1],
        ],
        [
          [0.9, 0.1],
          [0.1, 0.9],
        ],
        [0, 1],
      ),
    ).toBe(1);
  });
});
