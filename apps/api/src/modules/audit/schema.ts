import { z } from 'zod';

export const scoreOverrideReason = z.enum([
  'sales_review',
  'verified_information',
  'data_correction',
  'review_complete',
]);

/** Why a deal stage move was refused (SALE-005); the code is kept in the audit trail. */
export const dealTransitionRefusal = z.enum([
  'unknown_stage',
  'deal_closed',
  'stage_jump_not_allowed',
  'lost_reason_required',
  'note_required',
  'pipeline_missing',
]);

const identifier = z.string().min(1).max(255);
const timestamp = z.iso.datetime({ offset: true });
export const auditQuery = z.strictObject({
  cursor: z
    .string()
    .regex(/^[1-9][0-9]{0,18}$/)
    .refine((value) => value.length < 19 || value <= '9223372036854775807')
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  entity_type: identifier.optional(),
  entity_id: identifier.optional(),
  actor_id: identifier.optional(),
  correlation_id: z.guid().optional(),
  from: timestamp.optional(),
  to: timestamp.optional(),
});

export const auditEvent = z.object({
  id: z.guid(),
  tenant_id: z.guid(),
  occurred_at: timestamp,
  actor_type: z.enum(['user', 'service', 'system']),
  actor_id: z.string(),
  action: z.string(),
  entity_type: z.string(),
  entity_id: z.string().nullable(),
  outcome: z.enum(['success', 'denied', 'error']),
  changes: z.record(z.string(), z.unknown()).nullable(),
  correlation_id: z.guid(),
});
export const auditPage = z.object({
  items: z.array(auditEvent),
  next_cursor: z.string().nullable(),
});

export type AuditEntry = Omit<z.infer<typeof auditEvent>, 'id' | 'occurred_at'>;
export type AuditQuery = z.infer<typeof auditQuery>;
export type AuditPage = z.infer<typeof auditPage>;
