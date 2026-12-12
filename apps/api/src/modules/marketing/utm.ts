// UTM builder (PRD MKT-002, T-321): one spelling per value, so reports group "Instagram",
// " instagram" and "INSTAGRAM" together — trimmed, Persian letters unified, Latin lower-case,
// inner spaces as `_`. Applied to touchpoint UTM on input and to UTM a form page passes on.
import { normalizePersian } from '@lavin/i18n';

export const UTM_PARTS = ['source', 'medium', 'campaign', 'term', 'content'] as const;
export type UtmPart = (typeof UTM_PARTS)[number];
export type Utm = Partial<Record<UtmPart, string>>;

export const normalizeUtmValue = (value: string) =>
  normalizePersian(value).trim().toLowerCase().replace(/\s+/gu, '_').slice(0, 200);

/** Normalized parts; parts that end up empty are dropped. */
export function normalizeUtm(utm: Utm): Utm {
  const normalized: Utm = {};
  for (const part of UTM_PARTS) {
    const value = utm[part] === undefined ? '' : normalizeUtmValue(utm[part]);
    if (value) normalized[part] = value;
  }
  return normalized;
}

/** `target` with `utm_<part>` query parameters set (existing ones of the same name replaced). */
export function withUtm(target: string, utm: Utm) {
  const url = new URL(target);
  for (const part of UTM_PARTS) {
    const value = utm[part];
    if (value) url.searchParams.set(`utm_${part}`, value);
  }
  return url.href;
}
