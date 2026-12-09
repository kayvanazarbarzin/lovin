import { describe, expect, it } from 'vitest';
import { checkCopy } from './claims.ts';

const policy = {
  sources: [
    'لاوین CRM فارسی برای تیم‌های فروش است.',
    'در سال ۱۴۰۲ بیش از ۳۰۰ شرکت از لاوین استفاده کردند.',
  ],
  forbidden: ['ارزان', 'رایگان'],
};

describe('checkCopy', () => {
  it('keeps plain copy and cited claims whose numbers the source holds', () => {
    const text = 'با لاوین فروش را ساده کنید. بیش از ۳۰۰ شرکت از لاوین استفاده کردند [2].';
    const checked = checkCopy(text, policy);
    expect(checked.text).toBe(text);
    expect(checked.flags).toEqual([]);
    expect(checked.cited).toEqual([2]);
  });

  it('removes uncited statistics, quotes, customer statements and product claims, and says so', () => {
    const text = [
      'لاوین فروش شما را ۵۰٪ بیشتر می‌کند.',
      'بیش از ۵۰۰ شرکت از لاوین استفاده کردند [2].',
      '«بهترین ابزار سال» را امتحان کنید.',
      'مشتریان ما می‌گویند کارشان دو برابر سریع‌تر شد.',
      'لاوین بهترین CRM ایران است.',
      'Lavin is the best CRM.',
      'همین امروز شروع کنید.',
    ].join(' ');
    const checked = checkCopy(text, policy);
    expect(checked.text).toBe('همین امروز شروع کنید.');
    expect(checked.flags).toEqual(['uncited_claim_removed']);
    expect(checked.removed).toEqual({ uncited_claim: 6, forbidden_word: 0 });
  });

  it('a claim citing a source that does not exist is removed', () => {
    const checked = checkCopy('لاوین تنها CRM فارسی است [7].', policy);
    expect(checked.text).toBe('');
    expect(checked.removed.uncited_claim).toBe(1);
  });

  it('drops every sentence with a forbidden word, whatever its form', () => {
    const text = 'نسخهٔ آزمایشی رايگان است.\nلاوین CRM فارسی است [1].\nقیمت‌ها ارزان‌اند!';
    const checked = checkCopy(text, policy);
    expect(checked.text).toBe('لاوین CRM فارسی است [1].');
    expect(checked.flags).toEqual(['forbidden_word_removed']);
    expect(checked.removed.forbidden_word).toBe(2);
  });

  it('keeps one idea per line', () => {
    const checked = checkCopy('ایدهٔ اول\nایدهٔ دوم با آمار ۹۹٪\nایدهٔ سوم', policy);
    expect(checked.text.split('\n').filter(Boolean)).toEqual(['ایدهٔ اول', 'ایدهٔ سوم']);
  });
});
