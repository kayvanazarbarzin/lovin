// Task attachment upload relay (T-569): the browser posts the raw file with its media type; the
// BFF checks origin + CSRF token and streams the bytes to POST /tasks/{id}/attachments with the
// session's token. Size, type, antivirus, scope and permission are decided by the API.
import { refuse } from '../../../../../lib/http.ts';
import { mutationSession, passThrough } from '../../../../../lib/mutation.ts';
import { apiFetch } from '../../../../../lib/session.ts';
import { UUID } from '../../../../../lib/uuid.ts';

export const dynamic = 'force-dynamic';
const NO_STORE = { 'cache-control': 'no-store' };

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const fileName = new URL(request.url).searchParams.get('file_name') ?? '';
  if (!UUID.test(id) || !fileName) return refuse(400);
  const session = await mutationSession(request);
  if (!session) return refuse(403);
  const init = {
    method: 'POST',
    headers: { 'content-type': request.headers.get('content-type') ?? 'application/octet-stream' },
    body: request.body,
    // Node's fetch streams a request body only in half-duplex mode.
    duplex: 'half',
    signal: request.signal,
  } as RequestInit;
  const path = `/tasks/${id}/attachments?${new URLSearchParams({ file_name: fileName }).toString()}`;
  // The API may close the connection before the whole body is sent (413 for a large file).
  const upstream = await apiFetch(session, path, init).catch(() => null);
  if (!upstream)
    return Response.json({ code: 'UPLOAD_FAILED' }, { status: 502, headers: NO_STORE });
  return passThrough(upstream);
}
