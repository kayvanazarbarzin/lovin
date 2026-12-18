// In-app notifications (T-568): the API's shapes, where each notification leads, the bell's text
// and the channel preference form. A target is built only from a UUID parameter and a fixed path,
// so a notification can never send the browser off-site.
import { formatNumber, toLatinDigits, type Locale } from '@lavin/i18n';

export interface Notification {
  id: string;
  template: string;
  params: Record<string, string>;
  subject: string;
  text: string;
  read_at: string | null;
  created_at: string;
}

export const CHANNELS = ['in_app', 'email', 'bale'] as const;
export type Channel = (typeof CHANNELS)[number];
export interface Preference {
  channel: Channel;
  enabled: boolean;
  /** Bale chat id; only for `bale`. */
  address: string | null;
}

/** Window event the notifications page fires for each live notification (the bell counts it). */
export const NOTIFICATION_ARRIVED = 'lavin:notification-arrived';

export const FILTERS = ['all', 'unread'] as const;
export type Filter = (typeof FILTERS)[number];
export const filterOf = (value: string | undefined): Filter =>
  value === 'unread' ? 'unread' : 'all';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const under = (path: string, id: unknown) =>
  typeof id === 'string' && UUID.test(id) ? `${path}/${id}` : null;

const TARGETS: Record<string, (params: Record<string, unknown>) => string | null> = {
  'case.escalated': (params) => under('/support/cases', params['case_id']),
  'content.mentioned': (params) => under('/content/drafts', params['draft_id']),
  'knowledge.gate_failed': (params) => under('/knowledge', params['document_id']),
  // A task id does not name its board; the boards list is the way in.
  'task.mentioned': () => '/tasks/boards',
};

/** The page a notification is about, or null (e.g. a supervisor joining a call). */
export function targetOf(item: { template: unknown; params: unknown }): string | null {
  const target = typeof item.template === 'string' ? TARGETS[item.template] : undefined;
  const params = typeof item.params === 'object' && item.params !== null ? item.params : {};
  return target ? target(params as Record<string, unknown>) : null;
}

/** The bell's count: up to 99, then "99+" (the bell reads at most 100 unread). */
export function badgeText(count: number, locale: Locale) {
  return count > 99 ? `${formatNumber(99, locale)}+` : formatNumber(count, locale);
}

/** Bale chat ids are digits (Persian digits accepted); empty means none. */
export function chatIdOf(value: FormDataEntryValue | null) {
  const text = toLatinDigits(typeof value === 'string' ? value : '').trim();
  return text === '' ? null : text;
}

/** The preference form → the API's items; the chat id goes only with Bale. */
export function preferencesFromForm(form: FormData): Preference[] {
  return CHANNELS.map((channel) => ({
    channel,
    enabled: form.get(channel) === 'on',
    address: channel === 'bale' ? chatIdOf(form.get('bale_chat_id')) : null,
  }));
}

export type PreferenceState =
  { status: 'idle' } | { status: 'saved' } | { status: 'error'; reason: 'bale_chat_id' | 'failed' };

/** Bale cannot be on without a chat id (the API refuses it too). */
export const missingChatId = (items: Preference[]) =>
  items.some((item) => item.channel === 'bale' && item.enabled && !item.address);
