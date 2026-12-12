// Structured suggestions (T-527, AI-009): the model answers one item per line, its fields separated
// by `|` and the free text last (e.g. `telegram | 3 | S1 | caption`). Only the text passes the
// fact-claim guard — a field such as a day number would read as an unsourced statistic — and the
// caller validates the fields against what it offered. Lines without `|` are dropped.
import type { Access } from '@lavin/authz';
import { addTraceFlags } from './assist.ts';
import { groundedAnswer, type CopyDeps, type CopyRequest, type GeneratedCopy } from './copy.ts';
import { checkCopy } from './guard/claims.ts';

export const PLAN_PROMPTS = {
  campaign: 'marketing.campaign_plan',
  brandVoice: 'content.brand_voice',
} as const;

export interface PlanLine {
  /** The fields before the text, trimmed, as the model wrote them. */
  fields: string[];
  /** The guarded text with the answer's provenance. */
  copy: GeneratedCopy;
}

/** Lines of `a | b | text`; list markers and the outer pipes of a table row (`| a | text |`) are
 * dropped. */
export function planLines(text: string) {
  return text
    .split('\n')
    .map((line) => line.replace(/^\s*(\d{1,2}[.)-]|[-*•])\s+/u, '').trim())
    .map((line) => (/^\|.*\|$/u.test(line) ? line.slice(1, -1).trim() : line))
    .filter((line) => line.includes('|'))
    .map((line) => {
      const parts = line.split('|').map((part) => part.trim());
      return { fields: parts.slice(0, -1), text: parts.at(-1) ?? '' };
    });
}

export async function generatePlan(deps: CopyDeps, access: Access, request: CopyRequest) {
  const { offered, answer, provenance } = await groundedAnswer(deps, access, request);
  const policy = { sources: offered.map((source) => source.text), forbidden: request.forbidden };
  const lines: PlanLine[] = planLines(answer.text).map(({ fields, text }) => {
    const checked = checkCopy(text, policy);
    const copy = {
      ...provenance,
      text: checked.text,
      flags: checked.flags,
      removed: checked.removed,
    };
    return { fields, copy };
  });
  const flags = [...new Set(lines.flatMap((line) => line.copy.flags))];
  await addTraceFlags(deps.pool, { tenantId: access.tenantId, traceId: answer.traceId, flags });
  return { lines, flags, ...provenance };
}
