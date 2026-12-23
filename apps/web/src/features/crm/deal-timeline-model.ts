// What the deal page needs from an item of the deal's own timeline (T-579): the page it opens and
// the labels of the fields an edit changed, and what is said about a call asked for from the deal
// page: its status (T-605), or once it has ended how it went and the talk time (T-608). Pure, so it
// is unit-tested.
import { formatNumber, type Locale, type MessageKey, type Translate } from '@lavin/i18n';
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
  outcome?: string;
  duration_seconds?: number;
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
function callStatusKey(state: string | undefined): MessageKey | null {
  const known = (CALL_STATUSES as readonly string[]).includes(state ?? '');
  return known ? STATUS_KEYS[state as CallStatus] : null;
}

const OUTCOME_KEYS: Readonly<Record<string, MessageKey>> = {
  answered: 'crm.dealTimeline.outcome.answered',
  missed: 'crm.dealTimeline.outcome.missed',
  busy: 'crm.dealTimeline.outcome.busy',
  failed: 'crm.dealTimeline.outcome.failed',
  agent_missed: 'crm.dealTimeline.outcome.agentMissed',
};

function talkTime(total: number, t: Translate, locale: Locale) {
  const minutes = formatNumber(Math.floor(total / 60), locale);
  const seconds = formatNumber(total % 60, locale);
  return total < 60
    ? t('crm.dealTimeline.talk.seconds', { seconds })
    : t('crm.dealTimeline.talk.minutes', { minutes, seconds });
}

/** What the page says about a call: how it went and the talk time, else the request's status. */
export function callText(item: DealTimelineItem, t: Translate, locale: Locale): string | null {
  const outcome = Object.hasOwn(OUTCOME_KEYS, item.outcome ?? '')
    ? OUTCOME_KEYS[item.outcome as string]
    : undefined;
  const key = outcome ?? callStatusKey(item.state);
  if (!key) return null;
  return item.duration_seconds === undefined
    ? t(key)
    : `${t(key)} · ${talkTime(item.duration_seconds, t, locale)}`;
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
