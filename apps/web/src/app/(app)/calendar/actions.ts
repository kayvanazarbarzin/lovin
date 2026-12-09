'use server';
// BFF action of the shared calendar (T-323): a dropped item is moved by its owner — a touchpoint by
// its PATCH (If-Match = touchpoint version), content by the draft's schedule move, which is a BPM
// transition (If-Match = review version). The API decides scope, freeze window and approval.
import type { CalendarItem } from '../../../features/calendar/calendar-model.ts';
import { callApi, UUID, type Outcome } from '../../../lib/api-call.ts';

export interface Moved {
  status?: string;
}
type Target = Pick<CalendarItem, 'kind' | 'id' | 'version' | 'campaign' | 'draft_id'>;

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/u;

function request(version: number, body: object): RequestInit {
  return {
    headers: { 'content-type': 'application/json', 'if-match': `"${version}"` },
    body: JSON.stringify(body),
  };
}

export async function moveCalendarItem(item: Target, startsAt: string): Promise<Outcome<Moved>> {
  if (!ISO.test(startsAt) || !Number.isSafeInteger(item.version)) return invalid;
  if (item.kind === 'touchpoint') {
    const campaignId = item.campaign?.id ?? '';
    if (!UUID.test(item.id) || !UUID.test(campaignId)) return invalid;
    return callApi(`/campaigns/${campaignId}/touchpoints/${item.id}`, {
      method: 'PATCH',
      ...request(item.version, { scheduled_at: startsAt }),
    });
  }
  const draftId = item.draft_id ?? '';
  if (!UUID.test(draftId)) return invalid;
  return callApi(`/drafts/${draftId}/schedule`, {
    method: 'POST',
    ...request(item.version, { publish_at: startsAt }),
  });
}
