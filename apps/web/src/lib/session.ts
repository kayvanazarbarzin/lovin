// Session access for Server Components: the access token stays on the server.
import { correlationId, observed, traceHeaders } from '@lavin/observability';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { freshSession, safeReturnTo, SESSION_COOKIE } from './auth/flow.ts';
import type { Session } from './auth/store.ts';
import { server } from './server.ts';

export async function currentSession(): Promise<Session | null> {
  const { auth } = await server();
  return freshSession(auth, (await cookies()).get(SESSION_COOKIE)?.value);
}

/** The session, or a redirect to /auth/login that comes back to `returnTo`. */
export async function requireSession(returnTo: string): Promise<Session> {
  const session = await currentSession();
  if (!session) redirect('/auth/login?returnTo=' + encodeURIComponent(safeReturnTo(returnTo)));
  return session;
}

/** Calls the Lavin API with the session's access token (BFF; never from the browser). */
export async function apiFetch(session: Session, path: string, init: RequestInit = {}) {
  const { config } = await server();
  const incoming = (await headers()).get('x-correlation-id');
  const id = correlationId(incoming);
  const outgoing = new Headers(init.headers);
  outgoing.set('authorization', 'Bearer ' + session.accessToken);
  outgoing.set('x-correlation-id', id);
  return observed('web.api', id, () => {
    for (const [key, value] of Object.entries(traceHeaders())) outgoing.set(key, value);
    return fetch(new URL('/api/v1' + path, config.apiUrl), {
      ...init,
      cache: 'no-store',
      headers: outgoing,
    });
  });
}
