// Admin-defined labels in two languages (T-352): `{ fa, en? }`, Persian required. A plain string is
// the shape saved before T-352 and still loads as the Persian text, so no stored value or pinned
// version is rewritten; the editor saves the new shape, which becomes the next version.
import { z } from 'zod';

export type LabelLocale = 'fa' | 'en';
export type Label = string | { fa: string; en?: string | undefined };

/**
 * A label of at most `max` characters per language. `plain` is the field's rule from before T-352,
 * so every plain string that was valid then still loads (some fields allowed empty or untrimmed text).
 */
export function localizedLabel(max: number, plain: z.ZodType<string> = nonEmpty(max)) {
  const text = nonEmpty(max);
  return z.union([plain, z.strictObject({ fa: text, en: text.optional() })]);
}

function nonEmpty(max: number) {
  return z.string().trim().min(1).max(max);
}

/** The label in `locale`, else the Persian text. */
export function labelIn(label: Label, locale: LabelLocale): string {
  if (typeof label === 'string') return label;
  return (locale === 'en' ? label.en : undefined) ?? label.fa;
}

/** Same as labelIn for an optional label. */
export const optionalLabelIn = (label: Label | undefined, locale: LabelLocale) =>
  label === undefined ? undefined : labelIn(label, locale);
