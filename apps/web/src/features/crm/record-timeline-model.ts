// What the deal and lead pages need from an item of the record's own timeline (T-579, T-610): the page
// it opens and the labels of the fields an edit changed. Pure, so it is unit-tested.
import type { MessageKey } from '@lavin/i18n';
import type { DialedCall } from './timeline-text.ts';

export const RECORD_TIMELINE_TYPES = [
  'created',
  'stage',
  'edited',
  'quote',
  'contract',
  'meeting',
  'task',
  'call',
] as const;
export type RecordTimelineType = (typeof RECORD_TIMELINE_TYPES)[number];

export interface RecordTimelineItem extends DialedCall {
  type: RecordTimelineType;
  id: string;
  at: string;
  summary?: string;
  from?: string;
  to?: string;
  fields?: string[];
  version?: number;
  /** The item's own API path, e.g. /sales/documents/{id}. */
  link?: string;
}

/** The record whose page shows the timeline. */
export interface TimelineRecord {
  kind: 'deal' | 'lead';
  id: string;
}

export interface TimelinePage {
  items: RecordTimelineItem[];
  next_cursor: string | null;
}

const FIELD_LABELS: Record<string, MessageKey> = {
  title: 'crm.deal.title',
  amount: 'crm.deal.amount',
  contact_id: 'crm.deal.contact',
  account_id: 'crm.field.account_id',
  expected_close: 'crm.deal.expectedClose',
  forecast_category: 'crm.deal.forecastCategory',
  full_name: 'crm.field.full_name',
  status: 'crm.field.status',
  score_override: 'crm.field.score',
  owner_id: 'crm.field.owner',
};

/** Label keys of the changed fields; a name the page does not know is left out. */
export function fieldLabels(fields: readonly string[] | undefined): MessageKey[] {
  return (fields ?? []).flatMap((name) => {
    const key = FIELD_LABELS[name];
    return key ? [key] : [];
  });
}

const pageOf = (record: TimelineRecord) => `/crm/${record.kind}s/${record.id}`;

/** The web page of an item: a quote or contract opens under its deal; meetings and tasks have
 * their own pages at the API path's name. Audit items have none. */
export function itemHref(record: TimelineRecord, item: RecordTimelineItem): string | null {
  const id = item.link?.split('/').at(-1);
  if (!id) return null;
  if (item.type === 'quote' || item.type === 'contract') return `${pageOf(record)}/documents/${id}`;
  if (item.type === 'meeting') return `/meetings/${id}`;
  if (item.type === 'task') return `/tasks/${id}`;
  return null;
}

/** The record's page itself, one timeline page further back. */
export function olderHref(record: TimelineRecord, cursor: string | null): string | null {
  if (!cursor) return null;
  return `${pageOf(record)}?${new URLSearchParams({ timeline: cursor }).toString()}`;
}
