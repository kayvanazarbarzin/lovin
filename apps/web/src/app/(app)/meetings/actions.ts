'use server';
// BFF actions of the meetings (T-574): create a meeting for a lead or deal, and a guest's room link
// for an invited customer. Shapes are checked here; the API decides permission, scope and policy.
import type { MeetingBody, RoomLink } from '../../../features/meetings/meeting-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/u;
const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim().length >= 1 && value.length <= max;

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

function validInvitee(invitee: MeetingBody['invitees'][number]) {
  if (!isObject(invitee)) return false;
  if ('user_id' in invitee)
    return typeof invitee.user_id === 'string' && UUID.test(invitee.user_id);
  return text(invitee.name, 200) && (invitee.email === undefined || text(invitee.email, 200));
}

function valid(body: MeetingBody) {
  return (
    isObject(body) &&
    text(body.title, 200) &&
    (body.related_type === 'lead' || body.related_type === 'deal') &&
    typeof body.related_id === 'string' &&
    UUID.test(body.related_id) &&
    typeof body.starts_at === 'string' &&
    ISO.test(body.starts_at) &&
    typeof body.ends_at === 'string' &&
    ISO.test(body.ends_at) &&
    Array.isArray(body.invitees) &&
    body.invitees.length <= 50 &&
    body.invitees.every(validInvitee)
  );
}

export async function createMeeting(body: MeetingBody): Promise<Outcome<{ id: string }>> {
  if (!valid(body)) return invalid;
  const { title, related_type, related_id, starts_at, ends_at, invitees } = body;
  return callApi(
    '/meetings',
    post({ title, related_type, related_id, starts_at, ends_at, invitees }),
  );
}

export async function guestLink(meetingId: string, inviteeId: string): Promise<Outcome<RoomLink>> {
  if (!UUID.test(meetingId) || !UUID.test(inviteeId)) return invalid;
  const outcome = await callApi<RoomLink & { token?: string }>(
    `/meetings/${meetingId}/invitees/${inviteeId}/link`,
    post(),
  );
  // Only the address (it carries the token for the guest) and its expiry go to the browser.
  return outcome.ok
    ? { ok: true, value: { url: outcome.value.url, expires_at: outcome.value.expires_at } }
    : outcome;
}
