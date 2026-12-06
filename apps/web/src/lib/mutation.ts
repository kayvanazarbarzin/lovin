// Session for a BFF route handler that changes something: the page's own origin and the session's
// CSRF token (header `x-csrf-token`) are required, as for sign-out. Server actions need no token
// (Next.js checks their origin).
import { csrfValid } from './auth/flow.ts';
import type { Session } from './auth/store.ts';
import { server } from './server.ts';
import { currentSession } from './session.ts';

export async function mutationSession(request: Request): Promise<Session | null> {
  const [{ auth }, session] = await Promise.all([server(), currentSession()]);
  const valid = csrfValid({
    origin: request.headers.get('origin'),
    token: request.headers.get('x-csrf-token'),
    session,
    webUrl: auth.webUrl,
  });
  return valid ? session : null;
}

/** The API's problem (or any answer) passed through as JSON with its status. */
export async function passThrough(upstream: Response): Promise<Response> {
  const body = await upstream.text();
  return new Response(body || null, {
    status: upstream.status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}
