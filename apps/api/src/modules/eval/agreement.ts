// Judge calibration report (PRD EVL-007, T-409): for each judge, its stored verdict on an item
// (score ≥ the rubric's `pass_at` = pass, from the item's current round) against the item's latest
// human label for that judge. Per judge: pairs, % agreement, Cohen's kappa on pass/fail (null when
// chance agreement is 1 — both sides gave one class only) and every disagreement. Labels on items
// the judge did not score are counted as unpaired.
import { rubricSchema } from '@lavin/eval-service';
import type { Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import { JUDGES } from './labels.ts';
import { findRun, VIEW_RUN } from './runs.ts';

type Verdict = 'pass' | 'fail';
export interface Pair {
  item_id: string;
  ordinal: number;
  case_key: string;
  judge: (typeof JUDGES)[number];
  judge_score: number | null;
  human_verdict: Verdict;
  human_score: number | null;
  note: string;
  labelled_by: string;
  labelled_at: Date;
}

type Scored = Pair & { judge_score: number };

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

/** Cohen's kappa of two pass/fail raters over the same items; null when it is undefined. */
export function cohensKappa(pairs: { a: Verdict; b: Verdict }[]) {
  const n = pairs.length;
  if (n === 0) return null;
  const observed = pairs.filter((pair) => pair.a === pair.b).length / n;
  const passA = pairs.filter((pair) => pair.a === 'pass').length / n;
  const passB = pairs.filter((pair) => pair.b === 'pass').length / n;
  const chance = passA * passB + (1 - passA) * (1 - passB);
  return chance === 1 ? null : round4((observed - chance) / (1 - chance));
}

function judgeReport(judge: Pair['judge'], passAt: number, pairs: Scored[]) {
  const judged = pairs.map((pair) => ({
    ...pair,
    judge_verdict: (pair.judge_score >= passAt ? 'pass' : 'fail') as Verdict,
  }));
  const disagreements = judged.filter((pair) => pair.judge_verdict !== pair.human_verdict);
  const agreed = judged.length - disagreements.length;
  return {
    judge,
    pass_at: passAt,
    pairs: judged.length,
    agreed,
    agreement: judged.length ? round4(agreed / judged.length) : null,
    kappa: cohensKappa(judged.map((pair) => ({ a: pair.judge_verdict, b: pair.human_verdict }))),
    disagreements,
  };
}

export function agreementOf(pairs: Pair[], passAt: Partial<Record<Pair['judge'], number>>) {
  const scored = pairs.filter((pair): pair is Scored => pair.judge_score !== null);
  const judges = JUDGES.filter((judge) => scored.some((pair) => pair.judge === judge));
  return {
    judges: judges.map((judge) =>
      judgeReport(
        judge,
        passAt[judge] ?? 3,
        scored.filter((pair) => pair.judge === judge),
      ),
    ),
    unpaired_labels: pairs.length - scored.length,
  };
}

const PAIRS = `WITH latest AS (
    SELECT DISTINCT ON (l.run_item_id, l.judge) l.run_item_id, l.judge, l.verdict, l.score, l.note,
           l.created_by, l.created_at
      FROM eval.label l JOIN eval.run_item i ON i.id = l.run_item_id
     WHERE i.run_id = $1
     ORDER BY l.run_item_id, l.judge, l.created_at DESC, l.id DESC)
  SELECT i.id AS item_id, i.ordinal, c.key AS case_key, latest.judge, j.score AS judge_score,
         latest.verdict AS human_verdict, latest.score AS human_score, latest.note,
         latest.created_by AS labelled_by, latest.created_at AS labelled_at
    FROM latest JOIN eval.run_item i ON i.id = latest.run_item_id
    JOIN eval.test_case c ON c.id = i.case_id
    LEFT JOIN eval.judgement j ON j.run_item_id = i.id AND j.round = i.round
         AND j.judge = latest.judge AND j.status = 'scored'
   ORDER BY i.ordinal, latest.judge`;

/** The report of a run the caller may view; undefined when it is not in their scope. */
export async function runAgreement(db: Queryable, access: Access, runId: string) {
  const run = await findRun(db, access, { id: runId, permission: VIEW_RUN });
  if (!run) return undefined;
  const rubric = await db.query<{ rubric: unknown }>(
    `SELECT rv.rubric FROM eval.run r JOIN eval.rubric_version rv ON rv.id = r.rubric_version_id
      WHERE r.id = $1`,
    [run.id],
  );
  const parsed = rubricSchema.safeParse(rubric.rows[0]?.rubric);
  const passAt = Object.fromEntries(
    JUDGES.map((judge) => [judge, parsed.success ? parsed.data.judges[judge]?.pass_at : undefined]),
  );
  const { rows } = await db.query<Pair>(PAIRS, [run.id]);
  return { run_id: run.id, ...agreementOf(rows, passAt) };
}
