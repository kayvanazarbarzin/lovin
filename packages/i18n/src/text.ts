// Persian text at the boundary (NFR-001): one form of ی/ک, clean ZWNJ, Latin digits for storage
// and search. Display goes through the formatters, which print Persian digits.
import { TEHRAN } from './jalali.ts';

const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
export type Locale = 'fa' | 'en';

export function toLatinDigits(text: string): string {
  return text.replace(/[۰-۹٠-٩]/gu, (digit) =>
    String(Math.max(PERSIAN_DIGITS.indexOf(digit), ARABIC_DIGITS.indexOf(digit))),
  );
}

export function normalizePersian(text: string): string {
  return toLatinDigits(
    text
      .normalize('NFC')
      .replace(/[يى]/gu, 'ی')
      .replace(/ك/gu, 'ک')
      .replace(/ـ/gu, '')
      .replace(/\s*‌+\s*/gu, '‌'),
  ).trim();
}

const tag = (locale: Locale) => (locale === 'fa' ? 'fa-IR' : 'en-US');

export function formatNumber(value: number, locale: Locale = 'fa'): string {
  return new Intl.NumberFormat(tag(locale)).format(value);
}

export interface DateFormatOptions {
  locale?: Locale;
  timeZone?: string;
  withTime?: boolean;
  month?: 'long' | 'numeric';
}

/** Jalali for `fa`, Gregorian for `en`; always in the given zone (default Tehran). */
export function formatDate(date: Date, options: DateFormatOptions = {}): string {
  const locale = options.locale ?? 'fa';
  const calendar = locale === 'fa' ? 'fa-IR-u-ca-persian' : 'en-US';
  return new Intl.DateTimeFormat(calendar, {
    timeZone: options.timeZone ?? TEHRAN,
    year: 'numeric',
    month: options.month ?? 'long',
    day: 'numeric',
    ...(options.withTime ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}),
  }).format(date);
}

/** "فروردین ۱۴۰۴": month name, then year (ICU's fa pattern puts the year first). */
export function formatJalaliMonth(
  date: Date,
  options: Omit<DateFormatOptions, 'withTime' | 'month'> = {},
) {
  const locale = options.locale ?? 'fa';
  const tag = locale === 'fa' ? 'fa-IR-u-ca-persian' : 'en-u-ca-persian';
  const parts = new Intl.DateTimeFormat(tag, {
    timeZone: options.timeZone ?? TEHRAN,
    year: 'numeric',
    month: 'long',
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('month')} ${part('year')}`;
}

/** `formatDate` with the Jalali calendar regardless of locale digits. */
export function formatJalali(date: Date, options: Omit<DateFormatOptions, 'locale'> = {}) {
  return formatDate(date, { ...options, locale: 'fa' });
}

export function direction(locale: Locale): 'rtl' | 'ltr' {
  return locale === 'fa' ? 'rtl' : 'ltr';
}
