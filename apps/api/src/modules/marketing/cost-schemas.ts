// Request/response shapes of campaign costs (T-329): money is a decimal string as in campaign
// budgets, instants are ISO-8601 with offset (stored as UTC), text is Persian-normalized here.
import { normalizePersian } from '@lavin/i18n';
import { z } from 'zod';
import type { CostRow } from './costs.ts';

const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

export const costCreate = z
  .strictObject({
    amount: z.string().regex(/^\d{1,16}(\.\d{1,2})?$/),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    period_starts_at: instant,
    period_ends_at: instant,
    source: z.string().trim().min(1).max(100).transform(normalizePersian),
    touchpoint_id: z.guid().optional(),
    note: z.string().trim().max(500).transform(normalizePersian).optional(),
  })
  .refine((value) => value.period_ends_at > value.period_starts_at, {
    message: 'period_ends_at must be after period_starts_at',
    path: ['period_ends_at'],
  });
export type CostCreate = z.infer<typeof costCreate>;

export const costView = z.object({
  id: z.guid(),
  campaign_id: z.guid(),
  touchpoint_id: z.guid().nullable(),
  amount: z.string(),
  currency: z.string(),
  period_starts_at: z.iso.datetime(),
  period_ends_at: z.iso.datetime(),
  source: z.string(),
  method: z.enum(['manual', 'csv']),
  import_id: z.guid().nullable(),
  note: z.string(),
  created_by: z.guid(),
  created_at: z.iso.datetime(),
});

export const toCostView = (row: CostRow): z.infer<typeof costView> => ({
  ...row,
  period_starts_at: row.period_starts_at.toISOString(),
  period_ends_at: row.period_ends_at.toISOString(),
  created_at: row.created_at.toISOString(),
});
