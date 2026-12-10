// Offline gate on a fixture suite file (ADR-009 consequences, T-406): CI and offline installs have no
// model, so a fixture suite records each case's answer and each judge's verdict, and the approved
// baseline as judge means. The deterministic checks run live, verdicts go through the same strict
// parser as model output, and scoring and the gate are the runner's own. A rubric judge without a
// verdict is a judge error (the case fails), never a pass; `"skipped"` must be recorded explicitly.
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { runChecks } from './checks.ts';
import { evaluateGate, type GateItem, type JudgeMeans } from './gate.ts';
import { JUDGE_PROMPTS_VERSION } from './judge-prompts.ts';
import { parseVerdict, type Judgement } from './judges.ts';
import { JUDGES, rubricSchema, type JudgeName, type Rubric } from './rubric.ts';
import { scoreCase } from './score.ts';
import { source } from './types.ts';

const verdicts = z.partialRecord(z.enum(JUDGES), z.union([z.literal('skipped'), z.unknown()]));
const fixtureCase = z.strictObject({
  key: z.string().min(1),
  turns: z.array(z.strictObject({ role: z.enum(['user', 'assistant']), content: z.string() })),
  expected: z.string().nullable().default(null),
  must_include: z.array(z.string()).default([]),
  must_not_include: z.array(z.string()).default([]),
  answer: z.strictObject({
    kind: z.enum(['answer', 'refused', 'handoff']).default('answer'),
    text: z.string(),
    sources: z.array(source).default([]),
  }),
  verdicts,
});
export const fixtureSuiteSchema = z.strictObject({
  key: z.string().min(1),
  rubric: z.unknown(),
  baseline: z.partialRecord(z.enum(JUDGES), z.number().min(1).max(5)).nullable(),
  cases: z.array(fixtureCase).min(1),
});
type FixtureCase = z.output<typeof fixtureCase>;

function recorded(judge: JudgeName, value: unknown): Judgement {
  const base = { judge, promptVersion: JUDGE_PROMPTS_VERSION };
  if (value === 'skipped') return { ...base, status: 'skipped' };
  const verdict = value === undefined ? undefined : parseVerdict(judge, JSON.stringify(value));
  if (!verdict)
    return { ...base, status: 'judge_error', code: 'NO_VERDICT', output: '', tokens: 0 };
  return { ...base, status: 'scored', ...verdict, traceId: '', modelVersion: 'fixture', tokens: 0 };
}

function scoreFixture(rubric: Rubric, item: FixtureCase): GateItem {
  const checks = runChecks(rubric, {
    answer: item.answer,
    mustInclude: item.must_include,
    mustNotInclude: item.must_not_include,
  });
  const judgements = JUDGES.filter((judge) => rubric.judges[judge]).map((judge) =>
    recorded(judge, item.verdicts[judge]),
  );
  const score = scoreCase(rubric, judgements, checks);
  const scores: GateItem['scores'] = {};
  for (const judgement of judgements)
    if (judgement.status === 'scored') scores[judgement.judge] = judgement.score;
  return { status: score.errors.length ? 'failed' : 'done', critical: score.critical, scores };
}

/** The gate report of a fixture suite file; throws when the file is not a valid fixture suite. */
export async function gateFile(path: string) {
  const suite = fixtureSuiteSchema.parse(JSON.parse(await readFile(path, 'utf8')));
  const rubric = rubricSchema.parse(suite.rubric);
  const items = suite.cases.map((item) => scoreFixture(rubric, item));
  const baseline: JudgeMeans | null = suite.baseline
    ? Object.fromEntries(
        Object.entries(suite.baseline).map(([judge, mean]) => [judge, { mean, count: 0 }]),
      )
    : null;
  return { key: suite.key, report: evaluateGate({ rubric, items, baseline }) };
}
