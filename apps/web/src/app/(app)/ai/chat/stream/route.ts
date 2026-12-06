// Streamed knowledge answer relay (T-310): the browser posts {question, history}; the BFF checks
// origin + CSRF token, opens POST /ai/reply/stream with the session's token and passes the SSE
// events (`delta`, `done`, `error`) through unchanged. A refusal before the stream opens is the
// API's problem+json with its status.
import { refuse } from '../../../../../lib/http.ts';
import { mutationSession, passThrough } from '../../../../../lib/mutation.ts';
import { apiFetch } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
/** 20 history turns of at most 8 000 characters plus the question fit well below this. */
const MAX_BODY = 400_000;

export async function POST(request: Request) {
  const session = await mutationSession(request);
  if (!session) return refuse(403);
  const body = await request.text();
  if (body.length > MAX_BODY) return refuse(400);
  const upstream = await apiFetch(session, '/ai/reply/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body,
    signal: request.signal,
  });
  const isStream = upstream.headers.get('content-type')?.startsWith('text/event-stream');
  if (!upstream.ok || !isStream || !upstream.body) return passThrough(upstream);
  return new Response(upstream.body, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    },
  });
}
