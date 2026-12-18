// SSE relay of the caller's new in-app notifications (T-568): the browser never holds the access
// token, so the BFF opens the API stream (bound to the caller's own profile) with the session and
// passes the events through unchanged.
import { apiFetch, currentSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const session = await currentSession();
  if (!session) return new Response(null, { status: 401 });
  const upstream = await apiFetch(session, '/notifications/stream', {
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
