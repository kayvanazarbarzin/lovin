import type { NextRequest } from 'next/server';
import { completeLogin, LOGIN_COOKIE } from '../../../lib/auth/flow.ts';
import { redirectWith } from '../../../lib/http.ts';
import { server } from '../../../lib/server.ts';

export async function GET(request: NextRequest) {
  const { auth } = await server();
  const loginId = request.cookies.get(LOGIN_COOKIE)?.value;
  try {
    const done = await completeLogin(auth, request.nextUrl.search, loginId);
    return redirectWith(done.location, [done.cookie], [LOGIN_COOKIE]);
  } catch {
    // Expired, replayed or tampered callback: a public page offers a fresh start, no details.
    return redirectWith(new URL('/auth/error', auth.webUrl).href, [], [LOGIN_COOKIE]);
  }
}
