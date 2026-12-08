import { describe, expect, it } from 'vitest';
import { normalizeIdea } from './idea-text.ts';

describe('normalizeIdea', () => {
  it('treats Arabic ی/ک, ZWNJ, digits and punctuation variants as the same text', () => {
    const a = normalizeIdea('ویدیوی کوتاه: «۵ نکته» برای مشتری‌های جدید!');
    const b = normalizeIdea('ويديوي كوتاه 5 نكته براي مشتري هاي جديد');
    expect(a).toBe(b);
    expect(a).toBe('ویدیوی کوتاه 5 نکته برای مشتری های جدید');
  });
});
