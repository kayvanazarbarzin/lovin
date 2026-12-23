// What the deal page needs from an item of the deal's own timeline (T-579): the page it opens and
// the labels of the fields an edit changed, and the status text of a call asked for from the deal
// page (T-605). Pure, so it is unit-tested.
import type { MessageKey } from '@lavin/i18n';
import { CALL_STATUSES, STATUS_KEYS, type CallStatus } from '../cti/scheduled-calls-model.ts';

export const DEAL_TIMELINE_TYPES = [
  'created',
  'stage',
  'edited',
  'quote',
  'contract',
  'meeting',
  'task',
  'call',
] as const;
export type DealTimelineType = (typeof DEAL_TIMELINE_TYPES)[number];

export interface DealTimelineItem {
  type: DealTimelineType;
  id: string;
  at: string;
  summary?: string;
  from?: string;
  to?: string;
  fields?: string[];
  version?: number;
  state?: string;
  /** The item's own API path, e.g. /sales/documents/{id}. */
  link?: string;
}

const FIELD_LABELS: Record<string, MessageKey> = {
  title: 'crm.deal.title',
  amount: 'crm.deal.amount',
  contact_id: 'crm.deal.contact',
  account_id: 'crm.field.account_id',
  expected_close: 'crm.deal.expectedClose',
  forecast_category: 'crm.deal.forecastCategory',
};

/** Label keys of the changed fields; a name the page does not know is left out. */
export function fieldLabels(fields: readonly string[] | undefined): MessageKey[] {
  return (fields ?? []).flatMap((name) => {
    const key = FIELD_LABELS[name];
    return key ? [key] : [];
  });
}

/** The status text of a call item; a status the page does not know shows none. */
export function callStatusKey(state: string | undefined): MessageKey | null {
  const known = (CALL_STATUSES as readonly string[]).includes(state ?? '');
  return known ? STATUS_KEYS[state as CallStatus] : null;
}

/** The web page of an item: a quote or contract opens under the deal; meetings and tasks have
 * their own pages at the API path's name. Audit items have none. */
export function itemHref(dealId: string, item: DealTimelineItem): string | null {
  const id = item.link?.split('/').at(-1);
  if (!id) return null;
  if (item.type === 'quote' || item.type === 'contract')
    return `/crm/deals/${dealId}/documents/${id}`;
  if (item.type === 'meeting') return `/meetings/${id}`;
  if (item.type === 'task') return `/tasks/${id}`;
  return null;
}

/** The deal page itself, one timeline page further back. */
export function olderHref(dealId: string, cursor: string | null): string | null {
  if (!cursor) return null;
  return `/crm/deals/${dealId}?${new URLSearchParams({ timeline: cursor }).toString()}`;
}
