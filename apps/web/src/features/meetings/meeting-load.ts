// Server-side reads of the meeting pages (T-574). `null` means the API refused (403) or hides the
// meeting (404: absent, or neither in the caller's scope nor invited); the page shows "forbidden".
import type { Session } from '../../lib/auth/store.ts';
import { apiFetch } from '../../lib/session.ts';
import { readJson } from '../crm/load.ts';
import type { Meeting, MeetingSummary, RelatedType } from './meeting-model.ts';

export interface MeetingQuery {
  when: 'upcoming' | 'past';
  related?: { type: RelatedType; id: string };
  cursor?: string;
  limit?: number;
}

type Page = { items: MeetingSummary[]; next_cursor: string | null };

/** One page; a cursor the API refuses (stale or edited address) gives the first page instead. */
export async function loadMeetings(session: Session, query: MeetingQuery): Promise<Page | null> {
  const params = new URLSearchParams({ when: query.when, limit: String(query.limit ?? 50) });
  if (query.related) {
    params.set('related_type', query.related.type);
    params.set('related_id', query.related.id);
  }
  if (!query.cursor) return readJson<Page>(session, `/meetings?${params.toString()}`);
  params.set('cursor', query.cursor);
  const response = await apiFetch(session, `/meetings?${params.toString()}`);
  if (response.status !== 400) return response.ok ? ((await response.json()) as Page) : null;
  const { cursor: _refused, ...first } = query;
  return loadMeetings(session, first);
}

export function loadMeeting(session: Session, id: string) {
  return readJson<Meeting>(session, `/meetings/${id}`);
}
