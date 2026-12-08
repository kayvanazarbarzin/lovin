import { LOCALES, type Locale } from '@lavin/i18n';
import { z } from 'zod';

const locale = z.enum(LOCALES as [Locale, ...Locale[]]);
// Plain one- or multi-line text: no control character other than a line feed.
const hasControl = (text: string) =>
  Array.from(text).some((char) => {
    const code = char.charCodeAt(0);
    return (code < 32 && code !== 10) || code === 127;
  });

export const localeParams = z.object({ locale });
export const entryParams = z.object({ locale, key: z.string().min(1).max(200) });
export const ifMatch = z.object({
  'if-match': z
    .string()
    .regex(/^"?\d{1,15}"?$/, 'expected the version shown, e.g. "3" ("0" = not overridden yet)')
    .transform((value) => Number(value.replaceAll('"', ''))),
});
export const listQuery = z.object({
  locale: locale.optional(),
  q: z.string().trim().max(200).optional(),
});
export const changeBody = z.strictObject({
  text: z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .refine((text) => !hasControl(text), 'control characters are not allowed'),
});

export const entry = z.object({
  locale,
  key: z.string(),
  text: z.string().nullable(),
  version: z.int(),
});
const text = z.object({ default: z.string(), override: z.string().nullable(), version: z.int() });
export const listResult = z.object({
  total: z.int(),
  items: z.array(z.object({ key: z.string(), fa: text, en: text })),
});
export const overrides = z.record(z.string(), z.string());
