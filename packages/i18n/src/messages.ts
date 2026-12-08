// Message bundles (NFR-003): Persian is the default, English the fallback; a missing key shows
// the key itself so it is noticed. `{name}` placeholders take strings or locale-formatted numbers.
// A tenant may override single texts of one language (T-344); the bundles stay the defaults.
import en from '../en.json' with { type: 'json' };
import fa from '../fa.json' with { type: 'json' };
import { formatNumber, type Locale } from './text.ts';

export type MessageKey = keyof typeof fa;
/** Tenant texts of one language by key; keys outside the bundle are ignored. */
export type Overrides = Readonly<Record<string, string>>;
const bundles: Record<Locale, Partial<Record<MessageKey, string>>> = { fa, en };
const PLACEHOLDER = /\{(\w+)\}/gu;

/** The bundle text of a key in one language (Persian when the language lacks it). */
export function defaultText(key: MessageKey, locale: Locale): string {
  return bundles[locale][key] ?? bundles.fa[key] ?? key;
}

export function t(
  key: MessageKey,
  params: Record<string, string | number> = {},
  locale: Locale = 'fa',
  overrides: Overrides = {},
): string {
  const template = overrides[key] ?? defaultText(key, locale);
  return template.replace(PLACEHOLDER, (placeholder, name: string) => {
    const value = params[name];
    if (value === undefined) return placeholder;
    return typeof value === 'number' ? formatNumber(value, locale) : value;
  });
}

export type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;

/** `t` bound to one language and the tenant's overrides of it: what pages and components use. */
export function translator(locale: Locale, overrides: Overrides = {}): Translate {
  return (key, params = {}) => t(key, params, locale, overrides);
}

/** The distinct `{name}` placeholders of a text, sorted. */
export function placeholdersOf(text: string): string[] {
  return [...new Set(Array.from(text.matchAll(PLACEHOLDER), (match) => match[1] ?? ''))].sort();
}

export const isMessageKey = (value: string): value is MessageKey => Object.hasOwn(fa, value);
export const messageKeys = Object.keys(fa) as MessageKey[];
export const englishKeys = Object.keys(en);
