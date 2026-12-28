import type { NextRequest } from 'next/server';
import { startLogin } from '../../../lib/auth/flow.ts';
import { signInFailurePage } from '../../../lib/failure-page.ts';
import { redirectWith } from '../../../lib/http.ts';
import { server } from '../../../lib/server.ts';

export async function GET(request: NextRequest) {
  try {
    const { auth } = await server();
    const login = await startLogin(auth, request.nextUrl.searchParams.get('returnTo'));
    return redirectWith(login.location, [login.cookie]);
  } catch (error) {
    return signInFailurePage(error);
  }
}
