// Asset upload relay (T-314): the browser posts the raw file with its media type; the BFF checks
// origin + CSRF token and streams the bytes to POST /assets with the session's token. Unit scope,
// size, type and antivirus are decided by the API.
import { refuse } from '../../../../../lib/http.ts';
import { mutationSession, passThrough } from '../../../../../lib/mutation.ts';
import { apiFetch } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
const FIELDS = [
  'business_unit_id',
  'title',
  'file_name',
  'usage_rights',
  'licence_expires_at',
  'tags',
] as const;
const NO_STORE = { 'cache-control': 'no-store' };

export async function POST(request: Request) {
  const session = await mutationSession(request);
  if (!session) return refuse(403);
  const given = new URL(request.url).searchParams;
  const query = new URLSearchParams();
  for (const field of FIELDS) {
    const value = given.get(field);
    if (value !== null) query.set(field, value);
  }
  const init = {
    method: 'POST',
    headers: { 'content-type': request.headers.get('content-type') ?? 'application/octet-stream' },
    body: request.body,
    // Node's fetch streams a request body only in half-duplex mode.
    duplex: 'half',
    signal: request.signal,
  } as RequestInit;
  // The API may close the connection before the whole body is sent (413 for a large file).
  const upstream = await apiFetch(session, `/assets?${query.toString()}`, init).catch(() => null);
  if (!upstream)
    return Response.json({ code: 'UPLOAD_FAILED' }, { status: 502, headers: NO_STORE });
  return passThrough(upstream);
}
