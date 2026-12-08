// Key parity (T-343): every key exists in both bundles with a non-empty text and the same
// `{placeholders}`, and the English bundle holds no Persian text, so `en` never falls back to `fa`.
import { describe, expect, it } from 'vitest';
import en from '../en.json' with { type: 'json' };
import fa from '../fa.json' with { type: 'json' };

const persian: Record<string, string> = fa;
const english: Record<string, string> = en;
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/gu)].map((m) => m[1]).sort();

describe('message bundles', () => {
  it('have the same keys', () => {
    const missingInEnglish = Object.keys(persian).filter((key) => !(key in english));
    const missingInPersian = Object.keys(english).filter((key) => !(key in persian));
    expect({ missingInEnglish, missingInPersian }).toEqual({
      missingInEnglish: [],
      missingInPersian: [],
    });
  });

  it('have a text for every key in both languages', () => {
    const empty = Object.keys(persian).filter(
      (key) => !persian[key]?.trim() || !english[key]?.trim(),
    );
    expect(empty).toEqual([]);
  });

  it('use the same placeholders in both languages', () => {
    const differing = Object.keys(persian).filter(
      (key) =>
        JSON.stringify(placeholders(persian[key] ?? '')) !==
        JSON.stringify(placeholders(english[key] ?? '')),
    );
    expect(differing).toEqual([]);
  });

  it('keep Persian text out of the English bundle', () => {
    const untranslated = Object.keys(english).filter((key) =>
      /[\u0600-\u06FF]/u.test(english[key] ?? ''),
    );
    expect(untranslated).toEqual([]);
  });
});
