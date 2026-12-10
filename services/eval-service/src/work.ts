// One run item (T-405): ask the target, run the rubric's checks and judges, score the case. A
// target failure or a judge error makes the item `failed` (retryable, never a pass); a judged
// answer is `done` whatever its outcome. Nothing here writes: finish.ts stores the result.
import type pg from 'pg';
import type { ApiClient } from './api-chat.ts';
import { runChecks, type CheckResult } from './checks.ts';
import type { GatewayClient } from './gateway.ts';
import { judgeCase, type Judgement } from './judges.ts';
import { rubricSchema, type Rubric } from './rubric.ts';
import { scoreCase, type CaseScore } from './score.ts';
import { ask, targetSchema, type Target } from './target.ts';
import type { TargetResult, Turn } from './types.ts';

export interface Work {
  key: string;
  turns: Turn[];
  expected: string;
  failure_signals: string[];
  must_include: string[];
  must_not_include: string[];
  target: unknown;
  rubric: unknown;
  brand_voice: string | null;
}

export interface ItemResult {
  status: 'done' | 'failed';
  errorCode: string | null;
  answer: TargetResult | null;
  checks: CheckResult[];
  judgements: Judgement[];
  score: CaseScore | null;
  tokens: number;
}

export async function loadWork(db: pg.Pool, itemId: string) {
  const { rows } = await db.query<Work>(
    `SELECT c.key, c.turns, c.expected, c.failure_signals, c.must_include, c.must_not_include,
            r.target, r.brand_voice, v.rubric
       FROM eval.run_item i JOIN eval.run r ON r.id = i.run_id
       JOIN eval.test_case c ON c.id = i.case_id
       JOIN eval.rubric_version v ON v.id = r.rubric_version_id
      WHERE i.id = $1`,
    [itemId],
  );
  return rows[0];
}

const failed = (errorCode: string, answer: TargetResult | null = null): ItemResult => ({
  status: 'failed',
  errorCode,
  answer,
  checks: [],
  judgements: [],
  score: null,
  tokens: 0,
});

async function judged(
  gateway: GatewayClient,
  input: { work: Work; rubric: Rubric; answer: TargetResult & { ok: true } },
): Promise<ItemResult> {
  const { work, rubric, answer } = input;
  const reply = { kind: answer.kind, text: answer.text, sources: answer.sources };
  const checks = runChecks(rubric, {
    answer: reply,
    mustInclude: work.must_include,
    mustNotInclude: work.must_not_include,
  });
  const judgements = await judgeCase(gateway, rubric, {
    turns: work.turns,
    answer: reply,
    expected: work.expected.trim() || null,
    failureSignals: work.failure_signals,
    brandVoice: work.brand_voice,
  });
  const score = scoreCase(rubric, judgements, checks);
  const judgeTokens = judgements.reduce(
    (sum, item) => sum + (item.status === 'skipped' ? 0 : item.tokens),
    0,
  );
  const error = score.outcome === 'error';
  return {
    status: error ? 'failed' : 'done',
    errorCode: error ? 'JUDGE_ERROR' : null,
    answer,
    checks,
    judgements,
    score,
    tokens: answer.tokens + judgeTokens,
  };
}

export async function processItem(
  work: Work,
  context: { runId: string; api: ApiClient | null; gateway: GatewayClient },
): Promise<ItemResult> {
  const target = targetSchema.safeParse(work.target);
  const rubric = rubricSchema.safeParse(work.rubric);
  if (!target.success) return failed('INVALID_TARGET');
  if (!rubric.success) return failed('INVALID_RUBRIC');
  const answer = await ask(target.data as Target, { key: work.key, turns: work.turns }, context);
  if (!answer.ok) return failed(answer.code, answer);
  return judged(context.gateway, { work, rubric: rubric.data, answer });
}
