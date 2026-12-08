// API problem codes → message keys (T-343): a page maps the codes it knows, and every page falls
// back the same way (403 → forbidden, 404 → not found, else a generic error). Callers translate the
// key with their own `t`, so the text follows the UI language.
import type { MessageKey } from '@lavin/i18n';

export interface Problem {
  status?: number;
  code: string;
}

export function problemKey(codes: Readonly<Record<string, MessageKey>>, problem: Problem) {
  const key = codes[problem.code];
  if (key) return key;
  if (problem.status === 403) return 'common.forbidden';
  if (problem.status === 404) return 'common.notFound';
  return 'common.error';
}
