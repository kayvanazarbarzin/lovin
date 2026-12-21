// Case read model and lifecycle rules (E09.F1, T-120). Statuses: new → assigned (process start or
// assignment) → investigating/responded (process work) → awaiting_supervisor (SLA escalation) →
// closed. Every row is read inside the caller's scope for the permission at hand; out of scope
// looks exactly like a missing case. `contact_id` (T-588) is the Lavin id of the contact whose
// Corteza ref the case holds, so the case page can link it; the contact API checks its own scope.
import { scopeFilter, type Access } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import type { ClientBase, Pool } from 'pg';
import { z } from 'zod';
import { cursorAt, encodeCursor, type TimeCursor } from '../../time-cursor.ts';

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
  contact_id: z.guid().nullable(),
  team_id: z.guid().nullable(),
  assignee_id: z.guid().nullable(),
  consent_id: z.guid().nullable(),
  recording_id: z.guid().nullable(),
  resolution: z.string().nullable(),
  /** Set by the `sla.due` job (T-550); none for cases opened before it. */
  sla_due_at: z.iso.datetime().nullable(),
  version: z.int(),
  created_at: z.iso.datetime(),
  closed_at: z.iso.datetime().nullable(),
});
export type CaseView = z.infer<typeof caseView>;

type Instant = 'sla_due_at' | 'created_at' | 'closed_at';
type CaseRow = Omit<CaseView, 'number' | 'version' | 'contact_id' | Instant> & {
  tenant_id: string;
  number: string;
  version: string;
  sla_due_at: Date | null;
  created_at: Date;
  closed_at: Date | null;
  process_instance_id: string | null;
};

export type CasePermission = 'support.case.view' | 'support.case.assign' | 'support.case.close';

const COLUMNS = `id, tenant_id, number, title, status, severity, source, source_ref, crm_contact_id, team_id,
  assignee_id, consent_id, recording_id, resolution, sla_due_at, version, created_at, closed_at,
  process_instance_id`;

const SCOPE_COLUMNS = {
  tenant: 'tenant_id',
  businessUnit: 'business_unit_id',
  team: 'team_id',
  assignee: 'assignee_id',
  owner: 'assignee_id',
};

/** The case if it is in the caller's scope for `permission`; `lock` takes a row lock. */
export async function findCase(
  db: ClientBase | Pool,
  access: Access,
  input: { id: string; permission: CasePermission; lock?: boolean },
) {
  const scope = scopeFilter(access, input.permission, {
    columns: SCOPE_COLUMNS,
    firstParameter: 2,
  });
  const { rows } = await db.query<CaseRow>(
    `SELECT ${COLUMNS} FROM care.ticket WHERE id = $1 AND ${scope.text}${input.lock ? ' FOR UPDATE' : ''}`,
    [input.id, ...scope.values],
  );
  return rows[0];
}

/** The contact's Lavin id; null without a contact or for a ref that is not a Corteza record id. */
function contactIdOf(tenantId: string, crmContactId: string | null) {
  try {
    return crmContactId ? recordAggregateId(tenantId, 'contact', crmContactId) : null;
  } catch {
    return null;
  }
}

export function toCaseView(row: CaseRow): CaseView {
  const { process_instance_id: _engine, tenant_id: tenantId, ...rest } = row;
  return {
    ...rest,
    contact_id: contactIdOf(tenantId, row.crm_contact_id),
    number: Number(row.number),
    version: Number(row.version),
    sla_due_at: row.sla_due_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
    closed_at: row.closed_at?.toISOString() ?? null,
  };
}

/** Cases the caller may view, newest first; `next` when there may be more (T-550). */
export async function listCases(
  db: Pool,
  access: Access,
  input: { status?: CaseView['status'] | undefined; cursor: TimeCursor | null; limit: number },
) {
  const scope = scopeFilter(access, 'support.case.view', {
    columns: SCOPE_COLUMNS,
    firstParameter: 5,
  });
  const { rows } = await db.query<CaseRow & { cursor_at: string }>(
    `SELECT ${COLUMNS}, ${cursorAt('created_at')} FROM care.ticket
      WHERE ($1::text IS NULL OR status = $1)
        AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
        AND ${scope.text}
      ORDER BY created_at DESC, id DESC LIMIT $4`,
    [
      input.status ?? null,
      input.cursor?.at ?? null,
      input.cursor?.id ?? null,
      input.limit + 1,
      ...scope.values,
    ],
  );
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  const items = page.map(({ cursor_at: _cursor, ...row }) => toCaseView(row));
  return { items, next: rows.length > input.limit && last ? encodeCursor(last) : null };
}

/** A contact's open cases the caller may view, newest first, at most `limit` (T-560: what the voice
 * bot tells the caller about their own cases). */
export async function openCasesOf(
  db: Pool | ClientBase,
  access: Access,
  input: { contactId: string; limit: number },
) {
  const scope = scopeFilter(access, 'support.case.view', {
    columns: SCOPE_COLUMNS,
    firstParameter: 3,
  });
  const { rows } = await db.query<{ id: string; number: string; status: CaseView['status'] }>(
    `SELECT id, number, status FROM care.ticket
      WHERE crm_contact_id = $1 AND status <> 'closed' AND ${scope.text}
      ORDER BY created_at DESC, number DESC LIMIT $2`,
    [input.contactId, input.limit, ...scope.values],
  );
  return rows.map(({ id, number, status }) => ({ id, number: Number(number), status }));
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
