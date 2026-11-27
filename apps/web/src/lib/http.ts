// Cookie and redirect helpers for route handlers. Every BFF cookie uses the `__Host-` rules.
import { NextResponse } from 'next/server';
import type { CookieSpec } from './auth/flow.ts';

export function redirectWith(location: string, cookies: CookieSpec[] = [], clear: string[] = []) {
  const response = NextResponse.redirect(location, 303);
  for (const cookie of cookies) {
    response.cookies.set(cookie.name, cookie.value, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: cookie.maxAge,
    });
  }
  for (const name of clear) {
    response.cookies.set(name, '', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    });
  }
  return response;
}

/** Plain-text refusal without details (the browser sees no token or error text). */
export function refuse(status: 400 | 403) {
  return new NextResponse(null, { status, headers: { 'cache-control': 'no-store' } });
}
