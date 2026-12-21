// Deals on Corteza with versioned pipelines (SALE-005/006, T-109). The pipeline rules come from the
// `crm.pipelines` setting version the deal started on; a stage move is checked against them and
// refused with a reason, never applied half-way.
import { applyFieldPolicy, type Access } from '@lavin/authz';
import { recordAggregateId, type CrmRecord } from '@lavin/crm-adapter';
import { normalizePersian } from '@lavin/i18n';
import {
  activeVersion,
  findVersion,
  PIPELINES_KEY,
  pipelinesSchema,
  type Pipeline,
} from '@lavin/settings';
import { z } from 'zod';
import type { dealTransitionRefusal } from '../audit/index.ts';

type Database = Parameters<typeof activeVersion>[0];

export type Refusal = z.infer<typeof dealTransitionRefusal>;

/** The published pipelines, or the version a deal pinned (an earlier active version). */
export async function pipelinesAt(db: Database, tenantId: string, version?: number) {
  const ref = { key: PIPELINES_KEY, tenant: tenantId, environment: 'prod' as const };
  const row =
    version === undefined
      ? await activeVersion(db, ref)
      : await findVersion(db, ref, { version, wasActive: true });
  return row
    ? { version: row.version, pipelines: pipelinesSchema.parse(row.value).pipelines }
    : null;
}

export function checkTransition(
  pipeline: Pipeline,
  from: string,
  move: { to: string; lostReason?: string | undefined; note?: string | undefined },
): Refusal | null {
  const target = pipeline.stages.find((stage) => stage.id === move.to);
  if (!target) return 'unknown_stage';
  if (pipeline.stages.find((stage) => stage.id === from)?.outcome) return 'deal_closed';
  if (!(pipeline.transitions[from] ?? []).includes(move.to)) return 'stage_jump_not_allowed';
  if (target.outcome === 'lost' && !move.lostReason?.trim()) return 'lost_reason_required';
  if (target.requiresNote && !move.note?.trim()) return 'note_required';
  return null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
const uuid = (value: unknown) => {
  const found = text(value);
  return found && UUID.test(found) ? found : null;
};

/** T-504: how sure the owner is that an open deal closes in its period; none means pipeline. */
export const FORECAST_CATEGORIES = ['commit', 'best_case', 'pipeline', 'omitted'] as const;

export const deal = z.object({
  id: z.guid(),
  crm_ref: z.string(),
  title: z.string().optional(),
  amount: z.number().nullable(),
  stage_id: z.string(),
  pipeline_key: z.string(),
  pipeline_version: z.int(),
  lost_reason: z.string().optional(),
  expected_close: z.string().optional(),
  forecast_category: z.string().optional(),
  contact_id: z.guid().nullable(),
  account_id: z.guid().nullable(),
  lead_id: z.guid().nullable(),
  owner_id: z.guid().nullable(),
  /** The owner's display name, on GET /deals/{id} only (T-592). */
  owner_name: z.string().nullable().optional(),
  team_id: z.guid().nullable(),
  version: z.int(),
  created_at: z.string(),
});
export type Deal = z.infer<typeof deal>;

export function toDeal(access: Access, record: CrmRecord): Deal {
  const f = record.fields;
  const out: Deal = {
    id: recordAggregateId(access.tenantId, 'deal', record.id),
    crm_ref: record.id,
    amount: typeof f['amount'] === 'number' ? f['amount'] : null,
    stage_id: text(f['stage']) ?? '',
    pipeline_key: text(f['pipeline_key']) ?? '',
    pipeline_version: typeof f['pipeline_version'] === 'number' ? f['pipeline_version'] : 0,
    contact_id: uuid(f['contact_id']),
    account_id: uuid(f['account_id']),
    lead_id: uuid(f['lead_id']),
    owner_id: uuid(record.ownerUserId),
    team_id: uuid(record.teamId),
    version: record.revision,
    created_at: record.createdAt,
  };
  for (const key of ['title', 'lost_reason', 'expected_close', 'forecast_category'] as const) {
    const value = text(f[key]);
    if (value) out[key] = value;
  }
  return applyFieldPolicy(access, 'crm.deal', out) as Deal;
}

export const dealCreate = z.strictObject({
  title: z.string().trim().min(1).max(200),
  amount: z.number().nonnegative().max(1e15).optional(),
  pipeline_key: z.string().max(40),
  contact_id: z.guid().optional(),
  account_id: z.guid().optional(),
  lead_id: z.guid().optional(),
  expected_close: z.iso.date().optional(),
  forecast_category: z.enum(FORECAST_CATEGORIES).optional(),
});

/** Corteza fields of a new deal on the first stage of the pinned pipeline version. */
export function newDealFields(
  input: z.infer<typeof dealCreate>,
  pinned: { pipeline: Pipeline; version: number },
) {
  return {
    title: normalizePersian(input.title),
    amount: input.amount,
    contact_id: input.contact_id,
    account_id: input.account_id,
    lead_id: input.lead_id,
    expected_close: input.expected_close,
    forecast_category: input.forecast_category,
    pipeline_key: pinned.pipeline.key,
    pipeline_version: pinned.version,
    stage: pinned.pipeline.stages[0]?.id,
  };
}
