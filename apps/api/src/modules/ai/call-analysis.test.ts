import { describe, expect, it } from 'vitest';
import { callLabelsText, parseCallLabels } from './call-analysis.ts';

describe('call analysis answer', () => {
  it('reads the JSON labels, also inside other text, and normalizes the summary', () => {
    const answer =
      'نتیجه:\n{"summary": "مشتری از تاخير ارسال شاكي است", "sentiment": "negative", "complaint": true}';
    expect(parseCallLabels(answer)).toEqual({
      summary: 'مشتری از تاخیر ارسال شاکی است',
      sentiment: 'negative',
      complaint: true,
    });
  });

  it('refuses anything that is not the three labels', () => {
    for (const answer of [
      'شکایت دارد',
      '{"summary": "", "sentiment": "negative", "complaint": true}',
      '{"summary": "x", "sentiment": "angry", "complaint": true}',
      '{"summary": "x", "sentiment": "neutral", "complaint": "yes"}',
      '{"summary": "x", "sentiment": "neutral"',
    ])
      expect(() => parseCallLabels(answer), answer).toThrow(
        expect.objectContaining({ code: 'AI_ANSWER_INVALID' }),
      );
  });

  it('renders the labels as text for EVAL checks', () => {
    const text = callLabelsText({
      summary: 'پرسش ساعت کاری',
      sentiment: 'neutral',
      complaint: false,
    });
    expect(text).toBe('sentiment: neutral\ncomplaint: no\nsummary: پرسش ساعت کاری');
  });
});
