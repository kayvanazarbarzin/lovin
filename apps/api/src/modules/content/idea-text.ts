// Text form used for duplicate search (T-313): Persian-normalized (ی/ک, digits, kashida), ZWNJ and
// punctuation become spaces, lower case, single spaces — so "مشتری‌ها" and "مشتري ها" compare equal.
import { normalizePersian } from '@lavin/i18n';

export function normalizeIdea(text: string): string {
  return normalizePersian(text)
    .replace(/‌/gu, ' ')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}
