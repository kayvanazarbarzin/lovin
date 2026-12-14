// Server-side reads of the case pages (T-550). `null` means the API refused (403) or hides the case
// (404: absent or outside the caller's scope); the page then shows "forbidden".
import type { Session } from '../../lib/auth/store.ts';
import { apiFetch } from '../../lib/session.ts';
import type { Case, CaseFilter } from './case-model.ts';

async function read<T>(session: Session, path: string): Promise<T | null> {
  const response = await apiFetch(session, path);
  if (response.status === 403 || response.status === 404) return null;
  if (!response.ok) throw new Error(`support ${path.split('?')[0] ?? ''}: ${response.status}`);
  return (await response.json()) as T;
}

export function loadCases(session: Session, filter: { status: CaseFilter; cursor: string | null }) {
  const query = new URLSearchParams({ limit: '50' });
  if (filter.status !== 'all') query.set('status', filter.status);
  if (filter.cursor) query.set('cursor', filter.cursor);
  return read<{ items: Case[]; next_cursor: string | null }>(session, `/cases?${query.toString()}`);
}

export function loadCase(session: Session, id: string) {
  return read<Case>(session, `/cases/${id}`);
}
