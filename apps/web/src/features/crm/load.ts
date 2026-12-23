// Server-side reads of the account and contact pages (T-539). `null` means the API refused (403)
// or hides the record (404: absent or outside the caller's scope); the page shows "forbidden".
import type { Session } from '../../lib/auth/store.ts';
import { apiFetch } from '../../lib/session.ts';
import { NO_CHOICES, type AccountChoices, type AccountFilter } from './account-model.ts';
import type { CrmKind, CrmPage, CrmRecord } from './model.ts';
import type { TimelinePage, TimelineRecord } from './record-timeline-model.ts';
import type { DialedCall } from './timeline-text.ts';

export interface ListFilter {
  q?: string;
  ownerId?: string;
  accountId?: string;
  /** Account classification and province keys (T-536). */
  exact?: Partial<Record<AccountFilter, string>>;
  cursor?: string;
  limit?: number;
}

export async function readJson<T>(session: Session, path: string): Promise<T | null> {
  const response = await apiFetch(session, path);
  if (response.status === 403 || response.status === 404) return null;
  if (!response.ok) throw new Error(`crm ${path.split('?')[0] ?? ''}: ${response.status}`);
  return (await response.json()) as T;
}

export function loadPage(session: Session, kind: CrmKind, filter: ListFilter) {
  const params = new URLSearchParams({ limit: String(filter.limit ?? 50) });
  if (filter.q) params.set('q', filter.q);
  if (filter.ownerId) params.set('owner_id', filter.ownerId);
  if (filter.accountId && kind === 'contacts') params.set('account_id', filter.accountId);
  if (kind === 'accounts')
    for (const [name, value] of Object.entries(filter.exact ?? {}))
      if (value) params.set(name, value);
  if (filter.cursor) params.set('cursor', filter.cursor.slice(0, 2000));
  return readJson<CrmPage>(session, `/${kind}?${params.toString()}`);
}

export function loadRecord(session: Session, kind: CrmKind, id: string) {
  return readJson<CrmRecord>(session, `/${kind}/${id}`);
}

export interface TimelineItem extends DialedCall {
  type: string;
  id: string;
  at: string;
  summary?: string;
}

export function loadTimeline(session: Session, contactId: string, cursor?: string) {
  const params = new URLSearchParams({ limit: '20' });
  if (cursor) params.set('cursor', cursor.slice(0, 1000));
  return readJson<{ items: TimelineItem[]; next_cursor: string | null }>(
    session,
    `/contacts/${contactId}/timeline?${params.toString()}`,
  );
}

/** The own timeline of a deal (T-579) or a lead (T-610), 20 a page; `cursor` is the API's opaque
 * next_cursor. */
export function loadOwnTimeline(session: Session, record: TimelineRecord, cursor?: string) {
  const params = new URLSearchParams({ limit: '20' });
  if (cursor) params.set('cursor', cursor.slice(0, 1000));
  return readJson<TimelinePage>(
    session,
    `/${record.kind}s/${record.id}/timeline?${params.toString()}`,
  );
}

/** The tenant's customer types, tiers and industries; none when the API refuses. */
export async function loadChoices(session: Session): Promise<AccountChoices> {
  return (await readJson<AccountChoices>(session, '/accounts/choices')) ?? NO_CHOICES;
}

/**
 * Records a form starts with: the first 200 in scope, plus the current one; its picker searches
 * the rest (T-578).
 */
export async function recordOptions(session: Session, kind: CrmKind, current?: string) {
  const page = await loadPage(session, kind, { limit: 200 });
  const options = (page?.items ?? []).map((item) => ({ value: item.id, label: item.name ?? '' }));
  if (current && !options.some((option) => option.value === current)) {
    const record = await loadRecord(session, kind, current);
    options.push({ value: current, label: record?.name ?? current });
  }
  return options;
}

/** Accounts a contact can be linked to. */
export function accountOptions(session: Session, current?: string) {
  return recordOptions(session, 'accounts', current);
}
