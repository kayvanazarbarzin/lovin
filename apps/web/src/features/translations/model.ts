// Shapes of GET /admin/translations (T-344) and what a save/revert action reports to the page.
import type { Locale, MessageKey } from '@lavin/i18n';
import { problemKey } from '../../lib/problems.ts';

export interface TranslationText {
  default: string;
  override: string | null;
  /** If-Match for the next change; 0 = never overridden. */
  version: number;
}
export interface TranslationItem {
  key: string;
  fa: TranslationText;
  en: TranslationText;
}
export interface TranslationList {
  total: number;
  items: TranslationItem[];
}
export interface Editing {
  key: string;
  locale: Locale;
  text: TranslationText;
}

export type TranslationOutcome =
  { ok: true; kind: 'saved' | 'reverted' } | { ok: false; code: string };

const PROBLEMS: Record<string, MessageKey> = {
  PLACEHOLDER_MISMATCH: 'translations.problem.placeholders',
  VERSION_CONFLICT: 'translations.problem.conflict',
  VALIDATION_FAILED: 'translations.problem.validation',
  AUTHZ_DENIED: 'common.forbidden',
  TRANSLATION_KEY_UNKNOWN: 'common.notFound',
  TRANSLATION_NOT_OVERRIDDEN: 'translations.problem.conflict',
};

export function outcomeKey(outcome: TranslationOutcome): MessageKey {
  if (outcome.ok) return outcome.kind === 'saved' ? 'translations.saved' : 'translations.reverted';
  return problemKey(PROBLEMS, { code: outcome.code });
}
