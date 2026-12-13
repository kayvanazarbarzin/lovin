// One meeting recording for staff (T-543): the session's token goes to the API, which checks
// meeting.recording.view and the meeting's scope, records the download and decrypts the file while
// it streams; the bytes pass through unchanged. Without a session: the sign-in page.
import { UUID } from '../../../../../../lib/api-call.ts';
import { apiFetch, requireSession } from '../../../../../../lib/session.ts';

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!UUID.test(id)) return new Response(null, { status: 404 });
  const session = await requireSession('/meetings/recordings');
  const response = await apiFetch(session, `/meetings/recordings/${id}/file`);
  if (!response.ok) return new Response(null, { status: response.status === 503 ? 503 : 404 });
  const headers = new Headers({
    'content-type': 'video/mp4',
    'content-disposition': `attachment; filename="meeting-recording-${id}.mp4"`,
    'cache-control': 'no-store',
  });
  const length = response.headers.get('content-length');
  if (length) headers.set('content-length', length);
  return new Response(response.body, { headers });
}
