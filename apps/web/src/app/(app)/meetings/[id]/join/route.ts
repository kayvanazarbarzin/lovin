// Enter a meeting's room (T-574): with the session, the API checks meeting.room.join on the meeting
// (scope or invited) and mints this person's room token; the browser is sent on to the room address
// (the meeting page opens this in a new tab). Without a token — ended, meetings not set up, not
// found — it goes back to the meeting page with a code the page turns into a message.
import { joinCode } from '../../../../../features/meetings/meeting-model.ts';
import { post, UUID } from '../../../../../lib/api-call.ts';
import { apiFetch, currentSession } from '../../../../../lib/session.ts';
import { server } from '../../../../../lib/server.ts';

const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };

function to(location: string) {
  return new Response(null, { status: 303, headers: { ...headers, location } });
}

async function roomAddress(response: Response) {
  const body = (await response.json().catch(() => ({}))) as { url?: unknown };
  const url = typeof body.url === 'string' && URL.canParse(body.url) ? new URL(body.url) : null;
  return url && (url.protocol === 'https:' || url.protocol === 'http:') ? url.href : null;
}

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!UUID.test(id)) return new Response(null, { status: 404, headers });
  const page = new URL(`/meetings/${id}`, (await server()).config.webUrl);
  const session = await currentSession();
  if (!session) return to(page.href);
  const response = await apiFetch(session, `/meetings/${id}/token`, post());
  const room = response.ok ? await roomAddress(response) : null;
  if (room) return to(room);
  page.searchParams.set('join', joinCode(response.ok ? 502 : response.status));
  return to(page.href);
}
