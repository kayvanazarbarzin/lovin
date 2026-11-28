// SSE relay of the board's live card updates (T-116): the browser never holds the access token,
// so the BFF opens the API stream with the session and passes the events through unchanged.
import { apiFetch, currentSession } from '../../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request, context: { params: Promise<{ boardId: string }> }) {
  const { boardId } = await context.params;
  if (!UUID.test(boardId)) return new Response(null, { status: 404 });
  const session = await currentSession();
  if (!session) return new Response(null, { status: 401 });
  const upstream = await apiFetch(session, `/tasks/boards/${boardId}/stream`, {
    headers: { accept: 'text/event-stream' },
    signal: request.signal,
  });
  if (!upstream.ok || !upstream.body) return new Response(null, { status: upstream.status });
  return new Response(upstream.body, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    },
  });
}
