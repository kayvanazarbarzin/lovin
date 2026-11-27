import type { NextRequest } from 'next/server';
import { csrfValid, logout, SESSION_COOKIE } from '../../../lib/auth/flow.ts';
import { redirectWith, refuse } from '../../../lib/http.ts';
import { server } from '../../../lib/server.ts';

export async function POST(request: NextRequest) {
  const { auth } = await server();
  const sessionId = request.cookies.get(SESSION_COOKIE)?.value;
  const session = sessionId ? await auth.sessions.read(sessionId) : null;
  const form = await request.formData().catch(() => null);
  const token = request.headers.get('x-csrf-token') ?? String(form?.get('csrf') ?? '');
  const origin = request.headers.get('origin');
  if (!csrfValid({ origin, token, session, webUrl: auth.webUrl })) return refuse(403);
  return redirectWith(await logout(auth, sessionId), [], [SESSION_COOKIE]);
}
