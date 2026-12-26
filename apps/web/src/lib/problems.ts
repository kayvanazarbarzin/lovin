// API problem codes → message keys (T-343): a page maps the codes it knows, and every page falls
// back the same way (403 → forbidden, 404 → not found, else a generic error); an answer that never
// came (T-620, `settled`) reads the same everywhere. Callers translate the key with their own `t`, so
// the text follows the UI language.
import type { MessageKey } from '@lavin/i18n';

export interface Problem {
  status?: number;
  code: string;
}

/** An answer that never came (T-620, `settled`). */
export const LOST_PROBLEMS: Readonly<Record<string, MessageKey>> = {
  CONNECTION_LOST: 'common.connectionLost',
  PAGE_OUTDATED: 'common.pageOutdated',
};

export function problemKey(codes: Readonly<Record<string, MessageKey>>, problem: Problem) {
  const key = codes[problem.code] ?? LOST_PROBLEMS[problem.code];
  if (key) return key;
  if (problem.status === 403) return 'common.forbidden';
  if (problem.status === 404) return 'common.notFound';
  return 'common.error';
}

/** A lost answer, for the actions whose refusal carries the text's key itself. */
export const lostProblem = (lost: Problem) => ({
  ok: false as const,
  problem: problemKey({}, lost),
});
