// Called by Keycloak (server to server) when a user's SSO session ends.
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { backchannelLogout } from '../../../lib/auth/flow.ts';
import { refuse } from '../../../lib/http.ts';
import { server } from '../../../lib/server.ts';

export async function POST(request: NextRequest) {
  const { auth } = await server();
  const form = await request.formData().catch(() => null);
  const token = form?.get('logout_token');
  if (typeof token !== 'string') return refuse(400);
  try {
    await backchannelLogout(auth, token);
  } catch {
    return refuse(400);
  }
  return new NextResponse(null, { status: 200, headers: { 'cache-control': 'no-store' } });
}
