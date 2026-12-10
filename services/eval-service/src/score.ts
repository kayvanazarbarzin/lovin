// Scoring one case under a rubric (ADR-009 §4, T-404), fail-closed: a judge error or a missing
// judgement is never a pass, a critical failure fails whatever the other scores, and skipped judges
// and checks do not count.
import type { CheckResult } from './checks.ts';
import type { Judgement } from './judges.ts';
import { CHECKS, JUDGES, type JudgeName, type Rubric } from './rubric.ts';

export interface CaseScore {
  outcome: 'pass' | 'fail' | 'error';
  /** Weighted share 0–1 of what was judged and checked; null when a judge failed to answer. */
  score: number | null;
  /** Judges and checks whose critical failure failed the case. */
  critical: string[];
  /** Configured judges that gave `judge_error` or no judgement at all. */
  errors: JudgeName[];
}

type Rule = { weight: number; critical: boolean };

function judged(rubric: Rubric, judgements: Judgement[]) {
  const parts: { name: string; rule: Rule; value: number; failed: boolean }[] = [];
  const errors: JudgeName[] = [];
  for (const name of JUDGES) {
    const rule = rubric.judges[name];
    if (!rule) continue;
    const found = judgements.find((judgement) => judgement.judge === name);
    if (!found || found.status === 'judge_error') errors.push(name);
    if (found?.status !== 'scored') continue;
    const failed = found.score < rule.pass_at;
    parts.push({ name, rule, value: (found.score - 1) / 4, failed });
  }
  return { parts, errors };
}

function checked(rubric: Rubric, checks: CheckResult[]) {
  return CHECKS.flatMap((name) => {
    const rule = rubric.checks[name];
    const found = checks.find((result) => result.check === name);
    if (!rule || !found || found.status === 'skip') return [];
    const failed = found.status === 'fail';
    return [{ name, rule, value: failed ? 0 : 1, failed }];
  });
}

export function scoreCase(rubric: Rubric, judgements: Judgement[], checks: CheckResult[]) {
  const { parts, errors } = judged(rubric, judgements);
  const all = [...parts, ...checked(rubric, checks)];
  const critical = all.filter((part) => part.failed && part.rule.critical).map((part) => part.name);
  const total = all.reduce((sum, part) => sum + part.rule.weight, 0);
  const weighted = all.reduce((sum, part) => sum + part.rule.weight * part.value, 0);
  const score = errors.length ? null : total > 0 ? weighted / total : 1;
  const outcome: CaseScore['outcome'] = critical.length
    ? 'fail'
    : score === null
      ? 'error'
      : score >= rubric.pass_score
        ? 'pass'
        : 'fail';
  return { outcome, score, critical, errors } satisfies CaseScore;
}
