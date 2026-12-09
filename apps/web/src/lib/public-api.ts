// Calls to the API's public routes (T-321: short links, lead forms) for pages anyone may open:
// no session and no BFF state. The visitor's address (X-Forwarded-For, which Next.js fills from
// the socket when no proxy set it) and user agent go along, so the API can rate limit per visitor
// and flag bots; the API trusts X-Forwarded-For only from this server (API_TRUSTED_PROXIES).
import { correlationId } from '@lavin/observability';
import { headers } from 'next/headers';
import { z } from 'zod';

const apiUrl = z.url().default('http://127.0.0.1:3001');

export async function publicApi(path: string, init: RequestInit = {}) {
  const incoming = await headers();
  const outgoing = new Headers(init.headers);
  for (const name of ['x-forwarded-for', 'user-agent']) {
    const value = incoming.get(name);
    if (value) outgoing.set(name, value);
  }
  outgoing.set('x-correlation-id', correlationId(incoming.get('x-correlation-id')));
  const base = apiUrl.parse(process.env['LAVIN_API_URL']);
  return fetch(new URL('/api/v1/public' + path, base), {
    ...init,
    cache: 'no-store',
    redirect: 'manual',
    headers: outgoing,
  });
}
