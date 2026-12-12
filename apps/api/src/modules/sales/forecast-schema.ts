// Request and response shapes of the forecast API (T-504). Amounts are null when a field policy
// hides deal amounts from the caller.
import { z } from 'zod';
import { OWNER_TYPES } from './quota-schema.ts';

const periodFields = {
  kind: z.enum(['month', 'quarter']),
  year: z.coerce.number().int().min(1300).max(1600),
  number: z.coerce.number().int().min(1).max(12),
};
const quarterRule = (value: { kind: string; number: number }) =>
  value.kind === 'month' || value.number <= 4;

export const forecastQuery = z
  .object({ ...periodFields, by: z.enum(OWNER_TYPES) })
  .refine(quarterRule, 'a quarter is 1 to 4');
export type ForecastQuery = z.infer<typeof forecastQuery>;

export const forecastDealsQuery = z
  .object({ ...periodFields, owner_type: z.enum(OWNER_TYPES), owner_id: z.guid() })
  .refine(quarterRule, 'a quarter is 1 to 4');

export const trendQuery = z.object({ owner_type: z.enum(OWNER_TYPES), owner_id: z.guid() });

const amount = z.number().nullable();

export const forecastRow = z.object({
  owner_type: z.enum(OWNER_TYPES),
  owner_id: z.guid(),
  owner_name: z.string().nullable(),
  quota: z.object({ id: z.guid(), target_amount: z.number(), currency: z.string() }).nullable(),
  deals: z.int(),
  closed_won: amount,
  weighted: amount,
  commit: amount,
  best_case: amount,
  pipeline: amount,
  attainment: z.number().nullable(),
});
export type ForecastRow = z.infer<typeof forecastRow>;

export const forecastOut = z.object({
  period: z.object({
    kind: z.enum(['month', 'quarter']),
    year: z.int(),
    number: z.int(),
    starts_at: z.iso.datetime(),
    ends_at: z.iso.datetime(),
  }),
  by: z.enum(OWNER_TYPES),
  items: z.array(forecastRow),
});

export const forecastDeal = z.object({
  id: z.guid(),
  title: z.string(),
  owner_id: z.guid().nullable(),
  team_id: z.guid().nullable(),
  status: z.enum(['open', 'won']),
  category: z.enum(['commit', 'best_case', 'pipeline']).nullable(),
  expected_close: z.iso.date().nullable(),
  probability: z.int(),
  amount,
  weighted: amount,
});

export const trendPoint = z.object({
  week_start: z.iso.date(),
  target_amount: z.number(),
  currency: z.string(),
  closed_won: z.number(),
  weighted: z.number(),
  commit: z.number(),
  best_case: z.number(),
  pipeline: z.number(),
});
