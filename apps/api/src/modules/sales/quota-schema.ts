// Request and response shapes of /sales/territories and /sales/quotas (T-503).
import { normalizePersian } from '@lavin/i18n';
import { z } from 'zod';

export const OWNER_TYPES = ['user', 'team', 'territory', 'group'] as const;
export type OwnerType = (typeof OWNER_TYPES)[number];

export const idParams = z.object({ id: z.guid() });
export const ifMatch = z.object({ 'if-match': z.string().regex(/^(W\/)?"?\d{1,10}"?$/) });
export const versionOf = (header: string) => Number(header.replace(/\D/gu, ''));

const groupIds = z
  .array(z.guid())
  .min(1)
  .max(20)
  .refine((ids) => new Set(ids).size === ids.length, 'group ids repeat');
const territoryName = z.string().trim().min(1).max(120).transform(normalizePersian);

export const territoryCreate = z.strictObject({ name: territoryName, group_ids: groupIds });
export const territoryPatch = z
  .strictObject({ name: territoryName.optional(), group_ids: groupIds.optional() })
  .refine((patch) => Object.keys(patch).length > 0, 'nothing to change');

export const territoryOut = z.object({
  id: z.guid(),
  name: z.string(),
  groups: z.array(z.object({ id: z.guid(), key: z.string(), name: z.string() })),
  version: z.int(),
  updated_at: z.iso.datetime(),
});

export const territoryDeal = z.object({
  id: z.guid(),
  title: z.string(),
  stage: z.string(),
  owner_id: z.guid().nullable(),
  team_id: z.guid().nullable(),
});

export const period = z
  .strictObject({
    kind: z.enum(['month', 'quarter']),
    year: z.int().min(1300).max(1600),
    number: z.int().min(1).max(12),
  })
  .refine((value) => value.kind === 'month' || value.number <= 4, 'a quarter is 1 to 4');
const targetAmount = z.number().positive().max(1e15);
const currency = z.string().regex(/^[A-Z]{3}$/u);

export const quotaCreate = z.strictObject({
  owner_type: z.enum(OWNER_TYPES),
  owner_id: z.guid(),
  /** The responsible team; a team's own quota may leave it out. */
  team_id: z.guid().optional(),
  period,
  target_amount: targetAmount,
  currency: currency.default('IRR'),
});
export type QuotaCreate = z.infer<typeof quotaCreate>;

export const quotaPatch = z
  .strictObject({
    period: period.optional(),
    target_amount: targetAmount.optional(),
    currency: currency.optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, 'nothing to change');
export type QuotaPatch = z.infer<typeof quotaPatch>;

export const quotaQuery = z.object({
  year: z.coerce.number().int().min(1300).max(1600).optional(),
});

export const quotaOut = z.object({
  id: z.guid(),
  owner_type: z.enum(OWNER_TYPES),
  owner_id: z.guid(),
  owner_name: z.string().nullable(),
  team_id: z.guid(),
  team_name: z.string(),
  period: z.object({ kind: z.enum(['month', 'quarter']), year: z.int(), number: z.int() }),
  starts_at: z.iso.datetime(),
  ends_at: z.iso.datetime(),
  target_amount: z.number(),
  currency: z.string(),
  version: z.int(),
  updated_at: z.iso.datetime(),
});

export interface QuotaRow {
  id: string;
  tenant_id: string;
  team_id: string;
  team_name: string;
  owner_type: OwnerType;
  owner_id: string;
  owner_name: string | null;
  period_kind: 'month' | 'quarter';
  period_year: number;
  period_number: number;
  starts_at: Date;
  ends_at: Date;
  target_amount: string;
  currency: string;
  version: number;
  updated_at: Date;
}

export function toQuota(row: QuotaRow): z.infer<typeof quotaOut> {
  return {
    id: row.id,
    owner_type: row.owner_type,
    owner_id: row.owner_id,
    owner_name: row.owner_name,
    team_id: row.team_id,
    team_name: row.team_name,
    period: { kind: row.period_kind, year: row.period_year, number: row.period_number },
    starts_at: row.starts_at.toISOString(),
    ends_at: row.ends_at.toISOString(),
    target_amount: Number(row.target_amount),
    currency: row.currency,
    version: row.version,
    updated_at: row.updated_at.toISOString(),
  };
}
