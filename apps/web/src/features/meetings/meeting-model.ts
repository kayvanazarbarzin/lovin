// Meetings in the web app (T-574, API from T-124/T-526): record shapes, the new-meeting form → API
// body (a Jalali day and two clock times in Tehran), when the room can be entered, and Persian
// messages per problem code. The API decides scope, invitees and the room policy.
import type { MessageKey } from '@lavin/i18n';
import { atTime } from '../marketing/campaign-model.ts';

export type RelatedType = 'lead' | 'deal';

export interface MeetingSummary {
  id: string;
  title: string;
  related_type: RelatedType;
  related_id: string;
  contact_id: string | null;
  starts_at: string;
  ends_at: string;
}

export interface Invitee {
  id: string;
  kind: 'user' | 'customer';
  user_id: string | null;
  display_name: string;
  moderator: boolean;
}

export interface Meeting extends MeetingSummary {
  guest_lobby: boolean;
  invitees: Invitee[];
}

export interface RoomLink {
  url: string;
  expires_at: string;
}

export interface Guest {
  name: string;
  email: string;
}

export interface MeetingForm {
  title: string;
  day: string;
  start: string;
  end: string;
  users: string[];
  guests: Guest[];
}

export interface MeetingBody {
  title: string;
  related_type: RelatedType;
  related_id: string;
  starts_at: string;
  ends_at: string;
  invitees: ({ user_id: string } | { name: string; email?: string })[];
}

type Result<T> = { ok: true; value: T } | { ok: false; code: string };

export const TITLE_MAX = 200;
export const GUESTS_MAX = 10;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
/** Tokens open the room from 15 minutes before the start until 30 minutes after the end. */
const EARLY_MS = 15 * 60_000;
const LATE_MS = 30 * 60_000;

export const MEETING_PROBLEMS: Readonly<Record<string, MessageKey>> = {
  MEETING_TITLE: 'meeting.problem.title',
  MEETING_TIME: 'meeting.problem.time',
  MEETING_ORDER: 'meeting.problem.order',
  MEETING_GUEST: 'meeting.problem.guest',
  MEETING_TOO_LONG: 'meeting.problem.tooLong',
  UNKNOWN_INVITEE: 'meeting.problem.unknownInvitee',
  MEETING_ENDED: 'meeting.problem.ended',
  MEETINGS_NOT_CONFIGURED: 'meeting.problem.notConfigured',
  VALIDATION_FAILED: 'meeting.problem.invalid',
};

function guestsOf(guests: Guest[]): Result<{ name: string; email?: string }[]> {
  const filled = guests.filter((guest) => guest.name.trim() || guest.email.trim());
  const result: { name: string; email?: string }[] = [];
  for (const guest of filled) {
    const name = guest.name.trim();
    const email = guest.email.trim();
    if (!name || name.length > TITLE_MAX || (email && !EMAIL.test(email)))
      return { ok: false, code: 'MEETING_GUEST' };
    result.push(email ? { name, email } : { name });
  }
  return result.length > GUESTS_MAX
    ? { ok: false, code: 'MEETING_GUEST' }
    : { ok: true, value: result };
}

/** The form as `POST /meetings` expects it; an end at or before the start is refused here. */
export function meetingBody(
  form: MeetingForm,
  related: { type: RelatedType; id: string },
): Result<MeetingBody> {
  const title = form.title.trim();
  if (!title || title.length > TITLE_MAX) return { ok: false, code: 'MEETING_TITLE' };
  const startsAt = atTime(form.day, form.start);
  const endsAt = atTime(form.day, form.end);
  if (!startsAt || !endsAt) return { ok: false, code: 'MEETING_TIME' };
  if (Date.parse(endsAt) <= Date.parse(startsAt)) return { ok: false, code: 'MEETING_ORDER' };
  const guests = guestsOf(form.guests);
  if (!guests.ok) return guests;
  const users = [...new Set(form.users)].map((user_id) => ({ user_id }));
  return {
    ok: true,
    value: {
      title,
      related_type: related.type,
      related_id: related.id,
      starts_at: startsAt,
      ends_at: endsAt,
      invitees: [...users, ...guests.value],
    },
  };
}

export type JoinState = 'early' | 'open' | 'ended';

/** Whether a room token would be accepted now (the API's token window). */
export function joinState(meeting: { starts_at: string; ends_at: string }, now = Date.now()) {
  if (now < Date.parse(meeting.starts_at) - EARLY_MS) return 'early' as const;
  if (now > Date.parse(meeting.ends_at) + LATE_MS) return 'ended' as const;
  return 'open' as const;
}

/** The address of the lead or deal a meeting belongs to. */
export const relatedHref = (meeting: { related_type: RelatedType; related_id: string }) =>
  `/crm/${meeting.related_type === 'lead' ? 'leads' : 'deals'}/${meeting.related_id}`;

/** Why the join route sent the person back (`?join=`), as a message; null when unknown. */
const JOIN_MESSAGES: Readonly<Record<string, MessageKey>> = {
  ended: 'meeting.problem.ended',
  off: 'meeting.problem.notConfigured',
  failed: 'common.error',
};

export const joinMessage = (code: string | undefined) =>
  code && Object.hasOwn(JOIN_MESSAGES, code) ? (JOIN_MESSAGES[code] ?? null) : null;

/** The join route's code for an API answer to `POST /meetings/{id}/token`. */
export const joinCode = (status: number) =>
  status === 409 ? 'ended' : status === 503 ? 'off' : 'failed';
