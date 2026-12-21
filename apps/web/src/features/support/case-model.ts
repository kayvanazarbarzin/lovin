// Support cases on the web (T-550): the API's case shape (`GET /cases`, `GET /cases/{id}`), the
// list filter taken from the address, and the check of a close request before it is forwarded.
export const CASE_STATUSES = [
  'new',
  'assigned',
  'investigating',
  'awaiting_supervisor',
  'responded',
  'closed',
  'reopened',
] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];
export const CASE_FILTERS = ['all', ...CASE_STATUSES] as const;
export type CaseFilter = (typeof CASE_FILTERS)[number];

export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export const SOURCES = [
  'phone',
  'bale',
  'rubika',
  'telegram',
  'email',
  'webchat',
  'manual',
  'api',
] as const;

export interface Case {
  id: string;
  number: number;
  title: string;
  status: CaseStatus;
  severity: (typeof SEVERITIES)[number] | null;
  source: (typeof SOURCES)[number];
  source_ref: string | null;
  crm_contact_id: string | null;
  /** The contact's Lavin id (T-588), for the contact page and API. */
  contact_id: string | null;
  team_id: string | null;
  assignee_id: string | null;
  consent_id: string | null;
  recording_id: string | null;
  resolution: string | null;
  sla_due_at: string | null;
  version: number;
  created_at: string;
  closed_at: string | null;
}

export const RESOLUTION_MAX = 2000;

/** The status filter of the list address; anything unknown lists every status. */
export function caseFilter(value: string | undefined): CaseFilter {
  return (CASE_FILTERS as readonly string[]).includes(value ?? '') ? (value as CaseFilter) : 'all';
}

/** The API's paging cursor is base64url; anything else in the address is dropped. */
export function caseCursor(value: string | undefined): string | null {
  return value && /^[A-Za-z0-9_-]{1,200}$/.test(value) ? value : null;
}

/** The trimmed resolution, or null when it is empty or too long. */
export function validResolution(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= RESOLUTION_MAX ? trimmed : null;
}

/** Whether the SLA due instant has passed for a case that is still open. */
export function overdue(item: Pick<Case, 'sla_due_at' | 'status'>, now = new Date()): boolean {
  return item.status !== 'closed' && !!item.sla_due_at && new Date(item.sla_due_at) < now;
}
