// The caller's scheduled calls (T-591): what GET /cti/calls/scheduled returns, the record each one
// was booked from, and the texts for its status and for a refused cancel.
import type { MessageKey } from '@lavin/i18n';
import type { Related, RelatedType } from './schedule-call-model.ts';

export const CALL_STATUSES = [
  'requested',
  'dialing',
  'sent',
  'failed',
  'expired',
  'cancelled',
] as const;
export type CallStatus = (typeof CALL_STATUSES)[number];

export interface ScheduledCall {
  id: string;
  number: string;
  status: CallStatus;
  due_at: string;
  related_type: string | null;
  related_id: string | null;
}

export const STATUS_KEYS: Readonly<Record<CallStatus, MessageKey>> = {
  requested: 'cti.scheduled.status.requested',
  dialing: 'cti.scheduled.status.dialing',
  sent: 'cti.scheduled.status.sent',
  failed: 'cti.scheduled.status.failed',
  expired: 'cti.scheduled.status.expired',
  cancelled: 'cti.scheduled.status.cancelled',
};

export const CANCEL_PROBLEMS: Readonly<Record<string, MessageKey>> = {
  INVALID_TRANSITION: 'cti.scheduled.problem.tooLate',
  NOT_FOUND: 'cti.scheduled.problem.gone',
};

/** The API path for the caller's calls, or only those booked from one record. */
export function scheduledCallsPath(related?: Related): string {
  if (!related) return '/cti/calls/scheduled';
  const query = new URLSearchParams({ related_type: related.type, related_id: related.id });
  return `/cti/calls/scheduled?${query.toString()}`;
}

const RECORD_PAGES: Readonly<Record<RelatedType, { path: string; label: MessageKey }>> = {
  contact: { path: '/crm/contacts', label: 'cti.scheduled.contact' },
  case: { path: '/support/cases', label: 'cti.scheduled.case' },
  lead: { path: '/crm/leads', label: 'cti.scheduled.lead' },
  deal: { path: '/crm/deals', label: 'cti.scheduled.deal' },
};

/** The page of the record a call was booked from: a contact, a case, a lead (T-602) or a deal
 * (T-603); others have no page. */
export function relatedLink(call: ScheduledCall): { href: string; label: MessageKey } | null {
  if (!call.related_id || !/^[0-9a-f-]{36}$/u.test(call.related_id)) return null;
  const page = Object.hasOwn(RECORD_PAGES, call.related_type ?? '')
    ? RECORD_PAGES[call.related_type as RelatedType]
    : null;
  return page ? { href: `${page.path}/${call.related_id}`, label: page.label } : null;
}
