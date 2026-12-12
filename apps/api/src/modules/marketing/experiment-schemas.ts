// Request and response shapes of the A/B experiment API (T-510). A touchpoint-text experiment
// names a touchpoint, a landing-headline or form-CTA experiment a lead form; 2–4 variants keyed
// a–d with weights summing to 100 and exactly one baseline.
import { z } from 'zod';
import { TARGETS } from './experiments.ts';

const variant = z.strictObject({
  key: z.enum(['a', 'b', 'c', 'd']),
  text: z.string().trim().min(1).max(2000),
  weight: z.int().min(1).max(99),
  baseline: z.boolean(),
});

export const experimentCreate = z
  .strictObject({
    name: z.string().trim().min(1).max(200),
    target: z.enum(TARGETS),
    touchpoint_id: z.guid().optional(),
    lead_form_id: z.guid().optional(),
    min_sample: z.int().min(10).max(1_000_000),
    max_days: z.int().min(1).max(180),
    significance: z.union([z.literal(0.01), z.literal(0.05), z.literal(0.1)]).default(0.05),
    variants: z.array(variant).min(2).max(4),
  })
  .refine(
    (body) =>
      body.target === 'touchpoint_text'
        ? body.touchpoint_id !== undefined && body.lead_form_id === undefined
        : body.lead_form_id !== undefined && body.touchpoint_id === undefined,
    {
      message: 'touchpoint_text names a touchpoint, the other targets a lead form',
      path: ['target'],
    },
  )
  .refine((body) => new Set(body.variants.map((item) => item.key)).size === body.variants.length, {
    message: 'variant keys must differ',
    path: ['variants'],
  })
  .refine((body) => body.variants.filter((item) => item.baseline).length === 1, {
    message: 'exactly one baseline',
    path: ['variants'],
  })
  .refine((body) => body.variants.reduce((sum, item) => sum + item.weight, 0) === 100, {
    message: 'weights must sum to 100',
    path: ['variants'],
  });

const comparison = z.object({
  key: z.string(),
  difference: z.number(),
  ci_low: z.number(),
  ci_high: z.number(),
  z: z.number(),
  p_value: z.number(),
  significant: z.boolean(),
});

const result = z.object({
  decision: z.enum(['winner', 'no_winner']),
  winner: z.string().nullable(),
  reason: z.enum(['sample_reached', 'max_duration', 'manual']),
  significance: z.number(),
  corrected_significance: z.number(),
  arms: z.array(
    z.object({ key: z.string(), exposures: z.int(), conversions: z.int(), rate: z.number() }),
  ),
  comparisons: z.array(comparison),
});

export type ExperimentResult = z.infer<typeof result>;

export const experimentView = z.object({
  id: z.guid(),
  campaign_id: z.guid(),
  touchpoint_id: z.guid().nullable(),
  lead_form_id: z.guid().nullable(),
  name: z.string(),
  target: z.enum(TARGETS),
  metric: z.enum(['click', 'submission']),
  min_sample: z.int(),
  max_days: z.int(),
  significance: z.number(),
  status: z.enum(['draft', 'running', 'stopped']),
  created_at: z.iso.datetime(),
  started_at: z.iso.datetime().nullable(),
  stopped_at: z.iso.datetime().nullable(),
  ends_at: z.iso.datetime().nullable(),
  stop_reason: z.enum(['sample_reached', 'max_duration', 'manual']).nullable(),
  sample_reached: z.boolean(),
  version: z.int(),
  variants: z.array(
    z.object({
      key: z.string(),
      text: z.string(),
      weight: z.int(),
      baseline: z.boolean(),
      exposures: z.int(),
      conversions: z.int(),
      rate: z.number().nullable(),
    }),
  ),
  result: result.nullable(),
});
