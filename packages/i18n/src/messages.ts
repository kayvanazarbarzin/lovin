// Message bundles (NFR-003): Persian is the default, English the fallback; a missing key shows
// the key itself so it is noticed. `{name}` placeholders take strings or locale-formatted numbers.
import en from '../en.json' with { type: 'json' };
import fa from '../fa.json' with { type: 'json' };
import { formatNumber, type Locale } from './text.ts';

export type MessageKey = keyof typeof fa;
const bundles: Record<Locale, Partial<Record<MessageKey, string>>> = { fa, en };

export function t(
  key: MessageKey,
  params: Record<string, string | number> = {},
  locale: Locale = 'fa',
): string {
  const template = bundles[locale][key] ?? bundles.fa[key] ?? key;
  return template.replace(/\{(\w+)\}/gu, (placeholder, name: string) => {
    const value = params[name];
    if (value === undefined) return placeholder;
    return typeof value === 'number' ? formatNumber(value, locale) : value;
  });
}

export type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;

/** `t` bound to one language: what pages and components receive as the resolved UI language. */
export function translator(locale: Locale): Translate {
  return (key, params = {}) => t(key, params, locale);
}

export const messageKeys = Object.keys(fa) as MessageKey[];
export const englishKeys = Object.keys(en);
