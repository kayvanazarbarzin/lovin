// Public lead form shapes (T-321) shared by the page, its form and the server action.
import { LOST_PROBLEMS } from '../../lib/problems.ts';

export const FIELD_NAMES = ['full_name', 'phone', 'email', 'company_name'] as const;
export type FieldName = (typeof FIELD_NAMES)[number];

export interface LandingBlock {
  type: string;
  dir: string;
  text: string;
}

export interface PublicLeadForm {
  title: string;
  fields: { name: FieldName; required: boolean }[];
  consent_text: string;
  landing: { title: string; blocks: LandingBlock[] } | null;
  /** What search engines get (T-512): the same facts the SEO audit checks. */
  seo?: {
    title: string;
    description: string;
    canonical: string;
    hreflang: { lang: string; href: string }[];
    json_ld: Record<string, unknown>;
  };
}

export type SubmitState = { status: 'idle' | 'sent' } | { status: 'error'; code: string };

/** Problem codes the page explains; anything else is the generic message. */
const KNOWN = ['FIELD_REQUIRED', 'RATE_LIMITED', 'NOT_FOUND'] as const;
export const errorKey = (code: string) => {
  const known = KNOWN.find((item) => item === code);
  if (known) return `leadForm.error.${known}` as const;
  return LOST_PROBLEMS[code] ?? 'leadForm.error.generic';
};

const UTM_PARTS = ['source', 'medium', 'campaign', 'term', 'content'] as const;

/** `utm_*` query parameters of the page address, passed on with the submission. */
export function utmOf(query: Record<string, string | string[] | undefined>) {
  const utm: Record<string, string> = {};
  for (const part of UTM_PARTS) {
    const value = query[`utm_${part}`];
    const text = Array.isArray(value) ? value[0] : value;
    if (text?.trim()) utm[part] = text.trim().slice(0, 200);
  }
  return utm;
}
