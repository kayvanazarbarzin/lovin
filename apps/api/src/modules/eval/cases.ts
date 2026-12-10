// Golden-set cases (ADR-009, PRD EVL-001): the conversation sent to the target (ending with the
// user's message), the expected behaviour, failure signals, must / must-not phrases, a category,
// a weight and the documents expected to ground the answer. Only the category is normalized: turns, expectations and phrases are test data and
// reach the target exactly as written (a case may test Arabic ي or Persian digits on purpose).
import { normalizePersian } from '@lavin/i18n';
import { z } from 'zod';

export const MAX_CASES = 2000;
const CASE_KEY = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

const text = (max: number) => z.string().trim().min(1).max(max);
const phrases = z.array(text(500)).max(20).default([]);

export const turn = z.object({ role: z.enum(['user', 'assistant']), content: text(4000) });

export const caseInput = z.object({
  key: z.string().regex(CASE_KEY).optional(),
  category: text(64),
  turns: z
    .array(turn)
    .min(1)
    .max(20)
    .refine((turns) => turns.at(-1)?.role === 'user', { message: 'last_turn_not_user' }),
  expected: text(4000),
  failure_signals: phrases,
  must_include: phrases,
  must_not_include: phrases,
  weight: z.number().positive().max(100).default(1),
  /** Knowledge documents that should ground the answer (RAG diagnostics, T-408). */
  expected_sources: z.array(z.guid()).max(10).default([]),
});
export type CaseInput = z.output<typeof caseInput>;

export interface GoldenCase extends Omit<CaseInput, 'key'> {
  key: string;
}

/** A problem with one case: `index` is the case's position (1-based) in the version. */
export interface CaseIssue {
  index: number;
  field: string;
  code: string;
}

/** Keys default to the case's position; a key used twice is a problem on its second use. */
export function finishCases(inputs: CaseInput[]): { cases: GoldenCase[]; issues: CaseIssue[] } {
  const seen = new Set<string>();
  const issues: CaseIssue[] = [];
  const cases = inputs.map((input, offset) => {
    const key = input.key ?? String(offset + 1);
    if (seen.has(key)) issues.push({ index: offset + 1, field: 'key', code: 'duplicate_key' });
    seen.add(key);
    return { ...input, key, category: normalizePersian(input.category) };
  });
  return { cases, issues };
}
