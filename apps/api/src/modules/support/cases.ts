// Case read model and lifecycle rules (E09.F1, T-120). Statuses: new → assigned (process start or
// assignment) → investigating/responded (process work) → awaiting_supervisor (SLA escalation) →
// closed. Every row is read inside the caller's scope for the permission at hand; out of scope
// looks exactly like a missing case.
import { scopeFilter, type Access } from '@lavin/authz';
import type { ClientBase, Pool } from 'pg';
import { z } from 'zod';

export const CASE_STATUSES = [
  'new',
  'assigned',
  'investigating',
  'awaiting_supervisor',
  'responded',
  'closed',
  'reopened',
] as const;

export const caseView = z.object({
  id: z.guid(),
  number: z.int(),
  title: z.string(),
  status: z.enum(CASE_STATUSES),
  severity: z.string().nullable(),
  source: z.string(),
  source_ref: z.string().nullable(),
  crm_contact_id: z.string().nullable(),
  team_id: z.guid().nullable(),
  assignee_id: z.guid().nullable(),
  consent_id: z.guid().nullable(),
  recording_id: z.guid().nullable(),
  resolution: z.string().nullable(),
  version: z.int(),
  created_at: z.iso.datetime(),
  closed_at: z.iso.datetime().nullable(),
});
export type CaseView = z.infer<typeof caseView>;

type CaseRow = Omit<CaseView, 'number' | 'version' | 'created_at' | 'closed_at'> & {
  number: string;
  version: string;
  created_at: Date;
  closed_at: Date | null;
  process_instance_id: string | null;
};

export type CasePermission = 'support.case.view' | 'support.case.assign' | 'support.case.close';

const COLUMNS = `id, number, title, status, severity, source, source_ref, crm_contact_id, team_id,
  assignee_id, consent_id, recording_id, resolution, version, created_at, closed_at, process_instance_id`;

/** The case if it is in the caller's scope for `permission`; `lock` takes a row lock. */
export async function findCase(
  db: ClientBase | Pool,
  access: Access,
  input: { id: string; permission: CasePermission; lock?: boolean },
) {
  const scope = scopeFilter(access, input.permission, {
    columns: {
      tenant: 'tenant_id',
      businessUnit: 'business_unit_id',
      team: 'team_id',
      assignee: 'assignee_id',
      owner: 'assignee_id',
    },
    firstParameter: 2,
  });
  const { rows } = await db.query<CaseRow>(
    `SELECT ${COLUMNS} FROM care.ticket WHERE id = $1 AND ${scope.text}${input.lock ? ' FOR UPDATE' : ''}`,
    [input.id, ...scope.values],
  );
  return rows[0];
}

export function toCaseView(row: CaseRow): CaseView {
  const { process_instance_id: _engine, ...rest } = row;
  return {
    ...rest,
    number: Number(row.number),
    version: Number(row.version),
    created_at: row.created_at.toISOString(),
    closed_at: row.closed_at?.toISOString() ?? null,
  };
}

export type ReferenceRefusal =
  'unknown_consent' | 'unknown_recording' | 'recording_without_consent';

/**
 * Consent must be a granted consent of this tenant; a recording must be of this tenant and is only
 * referenced with a recording consent, its own or the one given here (E2E-02 step 3).
 */
export async function checkReferences(
  db: ClientBase,
  tenantId: string,
  input: { consentId?: string | undefined; recordingId?: string | undefined },
): Promise<ReferenceRefusal | null> {
  let consentPurpose: string | null = null;
  if (input.consentId) {
    const { rows } = await db.query<{ purpose: string }>(
      'SELECT purpose FROM cust.consent WHERE id = $1 AND tenant_id = $2 AND granted',
      [input.consentId, tenantId],
    );
    if (!rows[0]) return 'unknown_consent';
    consentPurpose = rows[0].purpose;
  }
  if (!input.recordingId) return null;
  const { rows } = await db.query<{ consented: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM cust.consent c WHERE c.id = r.consent_id AND c.granted) AS consented
       FROM call.recording r WHERE r.id = $1 AND r.tenant_id = $2`,
    [input.recordingId, tenantId],
  );
  if (!rows[0]) return 'unknown_recording';
  return rows[0].consented || consentPurpose === 'recording' ? null : 'recording_without_consent';
}
