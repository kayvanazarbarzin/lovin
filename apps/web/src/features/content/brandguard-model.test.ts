import { describe, expect, it } from 'vitest';
import { byConcern, guardKey, type GuardCheck } from './brandguard-model.ts';

describe('brandguard model', () => {
  it('finds message keys and leaves unknown codes to be shown as is', () => {
    expect(guardKey('check', 'forbidden_words')).toBe('brandguard.check.forbidden_words');
    expect(guardKey('reason', 'tone_check_unavailable')).toBe(
      'brandguard.reason.tone_check_unavailable',
    );
    expect(guardKey('reason', 'something_new')).toBeNull();
  });

  it('lists failed checks first, then warnings, then passes', () => {
    const check = (key: string, status: GuardCheck['status']): GuardCheck => ({
      key,
      status,
      reasons: [],
    });
    const sorted = byConcern([check('a', 'pass'), check('b', 'warn'), check('c', 'fail')]);
    expect(sorted.map((item) => item.key)).toEqual(['c', 'b', 'a']);
  });
});
