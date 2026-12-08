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

/**
 * Iranian phone numbers to E.164 (SALE-002): `09121234567`, `9121234567`, `00989121234567`,
 * `+98 912 123 4567` and Persian digits all become `+989121234567`; landlines likewise
 * (`021…` → `+9821…`). Other input is returned with separators removed.
 */
export function normalizeIranPhone(text: string): string {
  const cleaned = toLatinDigits(text).replace(/[\s().-]/g, '');
  let digits = cleaned.replace(/^(\+|00)/, '');
  if (digits === cleaned && digits.startsWith('0')) digits = '98' + digits.slice(1);
  else if (/^9\d{9}$/.test(digits)) digits = '98' + digits;
  return /^98\d{10}$/.test(digits) ? '+' + digits : cleaned;
}

/** The national form (`09…`) of an Iranian E.164 number, for matching records stored before E.164. */
export const nationalIranPhone = (e164: string) =>
  e164.startsWith('+98') ? '0' + e164.slice(3) : e164;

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

export const LOCALES: readonly Locale[] = ['fa', 'en'];
export const isLocale = (value: unknown): value is Locale =>
  typeof value === 'string' && (LOCALES as readonly string[]).includes(value);

/** UI language (NFR-003): the user's choice, else the tenant's `org.locale`, else Persian. */
export function resolveLocale(choice: unknown, tenantDefault: unknown): Locale {
  if (isLocale(choice)) return choice;
  return isLocale(tenantDefault) ? tenantDefault : 'fa';
}

export function direction(locale: Locale): 'rtl' | 'ltr' {
  return locale === 'fa' ? 'rtl' : 'ltr';
}
