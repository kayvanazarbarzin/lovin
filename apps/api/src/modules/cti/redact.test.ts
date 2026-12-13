import { describe, expect, it } from 'vitest';
import { EMAIL_MARK, NUMBER_MARK, redactSegments } from './redact.ts';

const one = (text: string) => redactSegments([{ text }]);

describe('redactSegments', () => {
  it('replaces card, national ID, phone and IBAN numbers in Persian or Latin digits', () => {
    const cases = [
      ['شماره کارتم ۶۰۳۷-۹۹۷۵-۱۲۳۴-۵۶۷۸ است', `شماره کارتم ${NUMBER_MARK} است`],
      ['کد ملی ۰۰۱۲۳۴۵۶۷۸ را بگویید', `کد ملی ${NUMBER_MARK} را بگویید`],
      ['با ۰۹۱۲ ۳۴۵ ۶۷۸۹ تماس بگیرید', `با ${NUMBER_MARK} تماس بگیرید`],
      ['call +98 21 8888 1234 now', `call ${NUMBER_MARK} now`],
      ['شبا IR820540102680020817909002', `شبا ${NUMBER_MARK}`],
      ['حساب ٠١٢٣٤٥٦٧٨٩ عربی', `حساب ${NUMBER_MARK} عربی`],
    ];
    for (const [text, expected] of cases) expect(one(text ?? '').segments[0]?.text).toBe(expected);
  });

  it('keeps short numbers, dates and amounts with thousands separators', () => {
    const text = 'سال ۱۴۰۲، ساعت ۱۰ و ۳۰ دقیقه، تاریخ 1402/12/05، مبلغ ۲۵۰٬۰۰۰٬۰۰۰ ریال';
    expect(one(text)).toEqual({ segments: [{ text }], count: 0 });
  });

  it('replaces e-mail addresses', () => {
    expect(one('ایمیل من ali.rezaei+crm@example.co.ir است').segments[0]?.text).toBe(
      `ایمیل من ${EMAIL_MARK} است`,
    );
  });

  it('replaces numbers written with other separators and one right after an .ir address', () => {
    const cases = [
      ['کارت ۶۰۳۷  ۹۹۱۸  ۱۲۳۴  ۵۶۷۸ است', `کارت ${NUMBER_MARK} است`],
      ['کارت ۶۰۳۷\u00a0۹۹۱۸\u00a0۱۲۳۴\u00a0۵۶۷۸ است', `کارت ${NUMBER_MARK} است`],
      ['card 6037.9918.1234.5678 ok', `card ${NUMBER_MARK} ok`],
      ['کارتم ۶۰۳۷، ۹۹۱۸، ۱۲۳۴، ۵۶۷۸ است', `کارتم ${NUMBER_MARK} است`],
      ['ایمیلم ali@shirkat.ir ۰۹۱۲۳۴۵۶۷۸۹ هست', `ایمیلم ${EMAIL_MARK} ${NUMBER_MARK} هست`],
      ['mail me ali@co.ir 09123456789', `mail me ${EMAIL_MARK} ${NUMBER_MARK}`],
    ];
    for (const [text, expected] of cases) expect(one(text ?? '').segments[0]?.text).toBe(expected);
  });

  it('takes linear time on long words without @', () => {
    const word = 'س'.repeat(1000);
    const segments = Array.from({ length: 450 }, () => ({ text: `${word} ${word}` }));
    const started = performance.now();
    expect(redactSegments(segments).count).toBe(0);
    expect(performance.now() - started).toBeLessThan(1000);
    const almost = `${'a'.repeat(200_000)}@`;
    const again = performance.now();
    redactSegments([{ text: almost }]);
    expect(performance.now() - again).toBeLessThan(1000);
  });

  it('finds a number split across segments and keeps the other fields', () => {
    const result = redactSegments([
      { start: 0, end: 2, text: 'کارتم ۶۰۳۷ ۹۹۷۵' },
      { start: 2, end: 4, text: '۱۲۳۴ ۵۶۷۸ است.' },
      { start: 4, end: 5, text: 'ممنون' },
    ]);
    expect(result.count).toBe(1);
    expect(result.segments).toEqual([
      { start: 0, end: 2, text: `کارتم ${NUMBER_MARK}` },
      { start: 2, end: 4, text: `${NUMBER_MARK} است.` },
      { start: 4, end: 5, text: 'ممنون' },
    ]);
  });
});
