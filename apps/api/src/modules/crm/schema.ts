// Lead contract (docs/api/openapi.yaml: Lead, LeadCreate, LeadPatch). Contact fields are optional
// in responses because field policies (`crm.contact`) may hide them.
import { LEAD_SOURCES as SOURCES, LEAD_STATUSES } from '@lavin/settings';
import { z } from 'zod';
import { scoreOverrideReason } from '../audit/index.ts';

export { SOURCES, LEAD_STATUSES };
export const UTM_PARTS = ['source', 'medium', 'campaign', 'term', 'content'] as const;

const utm = z.strictObject(
  Object.fromEntries(UTM_PARTS.map((part) => [part, z.string().trim().max(200).optional()])),
);

export const lead = z.object({
  id: z.guid(),
  crm_ref: z.string(),
  full_name: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().optional(),
  company_name: z.string().optional(),
  /** The customer account the lead belongs to (T-538); decides group-based assignment. Absent when
   * a `crm.contact` policy hides it, as the contract has it (a list with such a lead was a 500). */
  account_id: z.guid().nullable().optional(),
  /** GET /leads only (T-599): the account's name, when the caller may view that account. */
  account_name: z.string().optional(),
  status: z.enum(LEAD_STATUSES),
  source: z.enum(SOURCES),
  campaign_id: z.guid().nullable(),
  utm: z.record(z.string(), z.string()),
  score: z.int().min(0).max(100),
  score_override: z.int().nullable(),
  owner_id: z.guid().nullable(),
  /** The owner's display name, on GET /leads/{id} only (T-592). */
  owner_name: z.string().nullable().optional(),
  team_id: z.guid().nullable(),
  consent_id: z.guid().nullable(),
  duplicate_candidates: z.array(z.object({ id: z.string(), confidence: z.number() })),
  /** GET /leads/{id} only (T-540): the active rules' base and the rules this lead matches. */
  score_base: z.int().nullable().optional(),
  score_reasons: z
    .array(z.object({ field: z.enum(['source', 'status']), equals: z.string(), points: z.int() }))
    .optional(),
  version: z.int(),
  created_at: z.string(),
});
export type Lead = z.infer<typeof lead>;

export const leadCreate = z
  .strictObject({
    full_name: z.string().trim().min(1).max(200).optional(),
    phone: z.string().trim().min(3).max(32).optional(),
    email: z.email().max(200).optional(),
    company_name: z.string().trim().min(1).max(200).optional(),
    account_id: z.guid().optional(),
    source: z.enum(SOURCES),
    source_ref: z.string().trim().max(200).optional(),
    campaign_id: z.guid().optional(),
    utm: utm.optional(),
    consent: z
      .strictObject({
        marketing: z.boolean(),
        evidence: z
          .record(z.string(), z.unknown())
          .refine((evidence) => Object.keys(evidence).length > 0, 'evidence is required')
          .refine((evidence) => JSON.stringify(evidence).length <= 4000, 'evidence too large'),
      })
      .optional(),
  })
  .refine((input) => input.full_name || input.phone || input.email || input.company_name, {
    message: 'one of full_name, phone, email, company_name is required',
  });
export type LeadCreate = z.infer<typeof leadCreate>;

export const leadPatch = z
  .strictObject({
    full_name: z.string().trim().min(1).max(200).optional(),
    status: z.enum(LEAD_STATUSES).optional(),
    score_override: z.int().min(0).max(100).nullable().optional(),
    score_override_reason: scoreOverrideReason.optional(),
    owner_id: z.guid().optional(),
    account_id: z.guid().optional(),
  })
  .refine((input) => Object.keys(input).length > 0, { message: 'empty patch' })
  .refine(
    (input) => (input.score_override === undefined) === (input.score_override_reason === undefined),
    {
      path: ['score_override_reason'],
      message: 'score override and reason must be provided together',
    },
  );
export type LeadPatch = z.infer<typeof leadPatch>;

export const listQuery = z.strictObject({
  cursor: z.string().max(2000).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  sort: z.enum(['created_at', '-created_at', 'score', '-score']).default('-created_at'),
  q: z.string().max(200).optional(),
  status: z.enum(LEAD_STATUSES).optional(),
  source: z.enum(SOURCES).optional(),
  campaign_id: z.guid().optional(),
  owner_id: z.guid().optional(),
  /** One account's leads (T-596). */
  account_id: z.guid().optional(),
});

export const page = z.object({ items: z.array(lead), next_cursor: z.string().nullable() });
export const idParams = z.object({ id: z.guid() });
/** `If-Match: "<version>"` (a weak tag is accepted too). */
export const ifMatch = z.object({ 'if-match': z.string().regex(/^(W\/)?"?\d{1,10}"?$/) });
export const intakeHeaders = z.object({ 'idempotency-key': z.string().min(1).max(128).optional() });
export const mergeBody = z.strictObject({
  duplicate_ids: z.array(z.guid()).min(1).max(10),
  /** field name → id of the lead whose value the kept lead takes */
  field_resolution: z.record(z.string().max(50), z.guid()),
});
export const mergeResult = z.object({ merge_id: z.guid(), lead });
export const rollbackResult = z.object({
  merge_id: z.guid(),
  status: z.literal('rolled_back'),
  lead,
});
