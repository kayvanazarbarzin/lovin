import { z } from 'zod';

export const LEAD_SCORING_KEY = 'crm.lead_scoring';
export const LEAD_SCORING_TEST = 'crm.test_lead_scoring';

export const LEAD_STATUSES = [
  'new',
  'contacted',
  'qualified',
  'disqualified',
  'converted',
] as const;
export const LEAD_SOURCES = [
  'website',
  'webchat',
  'form',
  'bale',
  'rubika',
  'telegram',
  'phone',
  'email',
  'manual',
  'api',
  'import',
] as const;

const score = z.int().min(0).max(100);
const points = z.int().min(-100).max(100);
const rule = z.discriminatedUnion('field', [
  z.strictObject({ field: z.literal('source'), equals: z.enum(LEAD_SOURCES), points }),
  z.strictObject({ field: z.literal('status'), equals: z.enum(LEAD_STATUSES), points }),
]);
const check = z.strictObject({
  source: z.enum(LEAD_SOURCES),
  status: z.enum(LEAD_STATUSES),
  expected: score,
});

export const leadScoringSchema = z.strictObject({
  base: score,
  rules: z.array(rule).max(50),
  checks: z.array(check).min(1).max(50),
});
export type LeadScoring = z.infer<typeof leadScoringSchema>;

export function ruleScore(
  config: Pick<LeadScoring, 'base' | 'rules'>,
  lead: { source?: unknown; status?: unknown },
): number {
  const inputs = { source: lead.source ?? 'manual', status: lead.status ?? 'new' };
  const total = config.rules.reduce(
    (value, item) => value + (inputs[item.field] === item.equals ? item.points : 0),
    config.base,
  );
  return Math.max(0, Math.min(100, total));
}

export function checkLeadScoring({ value }: { value: unknown }) {
  const parsed = leadScoringSchema.safeParse(value);
  if (
    parsed.success &&
    parsed.data.checks.every((check) => ruleScore(parsed.data, check) === check.expected)
  )
    return Promise.resolve({ ok: true } as const);
  return Promise.resolve({ ok: false, reason: 'score_example_mismatch' } as const);
}
