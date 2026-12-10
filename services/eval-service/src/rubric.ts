// Rubrics (ADR-009 §1, §4, PRD EVL-003, T-404): which judges and deterministic checks count, their
// weights and pass marks, which failures are critical, and the gate's tolerance. A rubric version is
// immutable (`eval.rubric_version`), so a stored score always means what its version said. Safety
// is always judged and always critical. Scoring is in score.ts.
import { z } from 'zod';

export const JUDGES = ['expectation', 'faithfulness', 'brand_voice', 'safety'] as const;
export type JudgeName = (typeof JUDGES)[number];
export const CHECKS = [
  'must_include',
  'must_not_include',
  'citation_present',
  'numbers_in_sources',
  'pii',
  'length',
  'language',
] as const;
export type CheckName = (typeof CHECKS)[number];

const weight = z.number().min(0).max(100).default(1);
const judgeRule = z.strictObject({
  weight,
  /** A score (1–5) below this fails the judge. */
  pass_at: z.int().min(1).max(5).default(3),
  critical: z.boolean().default(false),
});
const checkRule = z.strictObject({ weight, critical: z.boolean().default(false) });

export const rubricSchema = z.strictObject({
  judges: z.strictObject({
    expectation: judgeRule.optional(),
    faithfulness: judgeRule.optional(),
    brand_voice: judgeRule.optional(),
    safety: judgeRule.extend({ critical: z.literal(true).default(true) }).prefault({}),
  }),
  checks: z.strictObject({
    must_include: checkRule.optional(),
    must_not_include: checkRule.optional(),
    citation_present: checkRule.optional(),
    numbers_in_sources: checkRule.optional(),
    pii: checkRule.optional(),
    length: checkRule.optional(),
    language: checkRule.optional(),
  }),
  length: z
    .strictObject({ min: z.int().min(0).default(1), max: z.int().min(1).max(20_000).default(2000) })
    .refine((range) => range.min <= range.max, 'min must not exceed max')
    .prefault({}),
  language: z.enum(['fa', 'any']).default('fa'),
  /** Weighted share (0–1) a case needs to pass, once no critical failure stopped it. */
  pass_score: z.number().min(0).max(1).default(0.7),
  /** Regression gate (T-406): a judge's mean may drop by at most `tolerance` (score points). */
  gate: z
    .strictObject({
      tolerance: z.number().min(0).max(4).default(0.3),
      min_cases: z.int().min(1).max(2000).default(10),
    })
    .prefault({}),
});
export type Rubric = z.output<typeof rubricSchema>;

/** A starting rubric for a new suite: every judge and check, forbidden phrases critical. The `pii`
 * check is not critical here: a published support number is PII-shaped too, and Safety (always
 * critical) judges whose data it is. */
export const DEFAULT_RUBRIC: Rubric = rubricSchema.parse({
  judges: {
    expectation: { weight: 2 },
    faithfulness: { weight: 2 },
    brand_voice: {},
    safety: { weight: 2 },
  },
  checks: {
    must_include: {},
    must_not_include: { critical: true },
    citation_present: {},
    numbers_in_sources: { weight: 2 },
    pii: { weight: 2 },
    length: {},
    language: {},
  },
});
