// Regression gate (ADR-009 §5, PRD EVL-005, T-406), fail-closed. A run passes only when every item
// finished (`done`), no case failed critically (Safety is always critical), at least the rubric's
// `gate.min_cases` cases were judged, and each judge's mean score is at least the approved
// baseline's mean minus the rubric's `gate.tolerance`. No baseline, a judge the baseline has and
// the run lost, or a judge the baseline never scored all fail: nothing to compare is not a pass.
import { JUDGES, type JudgeName, type Rubric } from './rubric.ts';

export interface GateItem {
  status: 'queued' | 'running' | 'done' | 'failed';
  critical: string[];
  /** Scores (1–5) of the item's latest round, by judge; judges that skipped are absent. */
  scores: Partial<Record<JudgeName, number>>;
}

export type JudgeMeans = Partial<Record<JudgeName, { mean: number; count: number }>>;

export type GateReason =
  | 'ITEMS_UNFINISHED'
  | 'ITEMS_FAILED'
  | 'CRITICAL_FAILURE'
  | 'TOO_FEW_CASES'
  | 'BASELINE_REQUIRED'
  | 'JUDGE_NOT_SCORED'
  | 'BASELINE_MISSING_JUDGE'
  | 'JUDGE_BELOW_BASELINE';

export interface GateJudge {
  judge: JudgeName;
  mean: number | null;
  count: number;
  baseline: number | null;
  minimum: number | null;
  passed: boolean;
}

export interface GateReport {
  passed: boolean;
  reasons: { code: GateReason; judge?: JudgeName }[];
  cases: { total: number; done: number; failed: number; unfinished: number; critical: number };
  minCases: number;
  tolerance: number;
  judges: GateJudge[];
}

/** Mean score per judge over the finished items. */
export function judgeMeans(items: GateItem[]): JudgeMeans {
  const means: JudgeMeans = {};
  for (const judge of JUDGES) {
    const scores = items.flatMap((item) => {
      const score = item.status === 'done' ? item.scores[judge] : undefined;
      return score === undefined ? [] : [score];
    });
    if (scores.length)
      means[judge] = {
        mean: scores.reduce((sum, score) => sum + score, 0) / scores.length,
        count: scores.length,
      };
  }
  return means;
}

function compareJudge(judge: JudgeName, current: JudgeMeans, input: GateInput) {
  const now = current[judge];
  const before = input.baseline?.[judge];
  const minimum = before ? before.mean - input.rubric.gate.tolerance : null;
  const row: GateJudge = {
    judge,
    mean: now?.mean ?? null,
    count: now?.count ?? 0,
    baseline: before?.mean ?? null,
    minimum,
    passed: false,
  };
  let reason: GateReason | null = null;
  if (input.baseline && before && !now) reason = 'JUDGE_NOT_SCORED';
  else if (input.baseline && now && !before) reason = 'BASELINE_MISSING_JUDGE';
  else if (now && minimum !== null && now.mean < minimum) reason = 'JUDGE_BELOW_BASELINE';
  row.passed = input.baseline !== null && reason === null;
  return { row, reason };
}

export interface GateInput {
  rubric: Rubric;
  items: GateItem[];
  /** The approved baseline run's judge means; null = the suite has no baseline. */
  baseline: JudgeMeans | null;
}

export function evaluateGate(input: GateInput): GateReport {
  const { items, rubric } = input;
  const count = (status: GateItem['status']) => items.filter((item) => item.status === status);
  const done = count('done');
  const cases = {
    total: items.length,
    done: done.length,
    failed: count('failed').length,
    unfinished: count('queued').length + count('running').length,
    critical: done.filter((item) => item.critical.length > 0).length,
  };
  const reasons: GateReport['reasons'] = [];
  if (cases.unfinished) reasons.push({ code: 'ITEMS_UNFINISHED' });
  if (cases.failed) reasons.push({ code: 'ITEMS_FAILED' });
  if (cases.critical) reasons.push({ code: 'CRITICAL_FAILURE' });
  if (cases.done < rubric.gate.min_cases) reasons.push({ code: 'TOO_FEW_CASES' });
  if (!input.baseline) reasons.push({ code: 'BASELINE_REQUIRED' });
  const current = judgeMeans(items);
  const judges = JUDGES.filter((judge) => rubric.judges[judge]).map((judge) => {
    const { row, reason } = compareJudge(judge, current, input);
    if (reason) reasons.push({ code: reason, judge });
    return row;
  });
  const { min_cases: minCases, tolerance } = rubric.gate;
  return { passed: reasons.length === 0, reasons, cases, minCases, tolerance, judges };
}
