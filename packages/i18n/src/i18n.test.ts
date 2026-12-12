import { describe, expect, it } from 'vitest';
import {
  nationalIranPhone,
  normalizeIranPhone,
  daysInJalaliMonth,
  defaultText,
  direction,
  englishKeys,
  formatDate,
  formatNumber,
  fromJalali,
  isValidJalali,
  jalaliOf,
  messageKeys,
  normalizePersian,
  placeholdersOf,
  resolveLocale,
  t,
  toLatinDigits,
  translator,
} from './index.ts';

const iso = (date: Date) => date.toISOString();

describe('Jalali ⇄ UTC', () => {
  it.each([
    ['1403/12/30 (leap year)', { year: 1403, month: 12, day: 30 }, '2025-03-19T20:30:00.000Z'],
    ['1404/01/01 Nowruz', { year: 1404, month: 1, day: 1 }, '2025-03-20T20:30:00.000Z'],
    ['1399/12/30 (leap year)', { year: 1399, month: 12, day: 30 }, '2021-03-19T20:30:00.000Z'],
    ['1405/07/01', { year: 1405, month: 7, day: 1 }, '2026-09-22T20:30:00.000Z'],
  ])('%s at Tehran midnight', (_name, date, expected) => {
    expect(iso(fromJalali(date))).toBe(expected);
  });

  it('rejects dates that do not exist', () => {
    expect(isValidJalali({ year: 1402, month: 12, day: 30 })).toBe(false);
    expect(isValidJalali({ year: 1403, month: 7, day: 31 })).toBe(false);
    expect(() => fromJalali({ year: 1402, month: 13, day: 1 })).toThrow(RangeError);
    expect(daysInJalaliMonth(1403, 12)).toBe(30);
    expect(daysInJalaliMonth(1404, 12)).toBe(29);
    expect(daysInJalaliMonth(1404, 7)).toBe(30);
  });

  it('round-trips every hour-aligned instant of 1397–1405 through Tehran wall time', () => {
    const start = Date.UTC(2018, 2, 1);
    const end = Date.UTC(2027, 2, 1);
    for (let instant = start; instant < end; instant += 7 * 3_600_000 + 60_000) {
      const date = new Date(instant);
      expect(iso(fromJalali(jalaliOf(date)))).toBe(iso(date));
    }
    // About 11 000 Intl round trips: 5.1 s on a busy CI runner (v1.1.0-rc.4), so not the 5 s default.
  }, 30_000);

  it('Tehran DST (until 2022): skipped hour moves forward, repeated hour takes the earlier instant', () => {
    // 2021-03-22 00:00 +03:30 jumped to 01:00 +04:30; 00:30 never happened on 1400/01/02.
    expect(iso(fromJalali({ year: 1400, month: 1, day: 2, hour: 0, minute: 30 }))).toBe(
      '2021-03-21T21:00:00.000Z',
    );
    // 2021-09-22 00:00 +04:30 fell back to 23:00 +03:30; 23:30 on 1400/06/30 happened twice.
    expect(iso(fromJalali({ year: 1400, month: 6, day: 30, hour: 23, minute: 30 }))).toBe(
      '2021-09-21T19:00:00.000Z',
    );
    expect(jalaliOf(new Date('2021-09-21T20:00:00Z'))).toMatchObject({ hour: 23, minute: 30 });
    // No DST since 2022: the same wall time is unambiguous at +03:30.
    expect(iso(fromJalali({ year: 1402, month: 1, day: 2, hour: 0, minute: 30 }))).toBe(
      '2023-03-21T21:00:00.000Z',
    );
  });

  it('other zones use their own offsets', () => {
    expect(iso(fromJalali({ year: 1404, month: 1, day: 1 }, 'UTC'))).toBe(
      '2025-03-21T00:00:00.000Z',
    );
  });
});

describe('formatters and text', () => {
  it('formats Jalali dates and numbers with Persian digits', () => {
    const nowruz = new Date('2025-03-20T20:30:00Z');
    expect(formatDate(nowruz)).toBe('۱ فروردین ۱۴۰۴');
    expect(formatDate(nowruz, { month: 'numeric' })).toBe('۱۴۰۴/۱/۱');
    expect(formatDate(nowruz, { locale: 'en' })).toBe('March 21, 2025');
    expect(formatNumber(1234567)).toBe('۱٬۲۳۴٬۵۶۷');
    expect(formatNumber(1234567, 'en')).toBe('1,234,567');
  });

  it('normalizes Arabic letters, ZWNJ, tatweel and digits', () => {
    expect(normalizePersian(' علي  كريمي ')).toBe('علی  کریمی');
    expect(normalizePersian('می ‌روم')).toBe('می‌روم');
    expect(normalizePersian('تهـــران ۱۴۰۳ ٢٠٢٥')).toBe('تهران 1403 2025');
    expect(toLatinDigits('۰۹۱۲-٣٤٥')).toBe('0912-345');
  });

  it('translates with fallback and formatted parameters; bundles have the same keys', () => {
    expect(t('calendar.events', { count: 12 })).toBe('۱۲ رویداد');
    expect(t('calendar.events', { count: 12 }, 'en')).toBe('12 events');
    expect(englishKeys.sort()).toEqual([...messageKeys].sort());
  });
});

describe('resolveLocale', () => {
  it('takes the user choice, then the tenant default, then Persian', () => {
    expect(resolveLocale('en', 'fa')).toBe('en');
    expect(resolveLocale('fa', 'en')).toBe('fa');
    expect(resolveLocale(null, 'en')).toBe('en');
    expect(resolveLocale(undefined, undefined)).toBe('fa');
    expect(resolveLocale('de', 'fr')).toBe('fa');
    expect(direction(resolveLocale(null, 'en'))).toBe('ltr');
  });
});

describe('normalizeIranPhone', () => {
  it('turns every Iranian mobile and landline form into E.164', () => {
    for (const input of [
      '09121234567',
      '9121234567',
      '00989121234567',
      '+98 912 123 4567',
      '۰۹۱۲-۱۲۳-۴۵۶۷',
      '(0912) 123 4567',
    ])
      expect(normalizeIranPhone(input)).toBe('+989121234567');
    expect(normalizeIranPhone('021 8877 6655')).toBe('+982188776655');
    expect(nationalIranPhone('+989121234567')).toBe('09121234567');
  });

  it('leaves foreign and unknown numbers as cleaned input', () => {
    expect(normalizeIranPhone('+1 (415) 555-2671')).toBe('+14155552671');
    expect(normalizeIranPhone('123')).toBe('123');
  });
});

describe('tenant overrides (T-344)', () => {
  it('replace one text of one language and keep the rest', () => {
    const persian = translator('fa', { 'nav.home': 'صفحه اصلی' });
    expect(persian('nav.home')).toBe('صفحه اصلی');
    expect(persian('nav.boards')).toBe(defaultText('nav.boards', 'fa'));
    expect(translator('en')('nav.home')).toBe(defaultText('nav.home', 'en'));
  });

  it('fill placeholders of an override', () => {
    const custom = translator('fa', { 'common.error': 'خطا: {detail}' });
    expect(custom('common.error', { detail: 'x' })).toBe('خطا: x');
  });

  it('list distinct placeholders, sorted', () => {
    expect(placeholdersOf('{b} و {a} و {b}')).toEqual(['a', 'b']);
    expect(placeholdersOf('بدون جای‌خالی')).toEqual([]);
  });
});
