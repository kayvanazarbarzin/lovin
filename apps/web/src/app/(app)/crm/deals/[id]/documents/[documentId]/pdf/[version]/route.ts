// The PDF of one version for staff (T-542): the session's token goes to the API, which checks the
// view grant and scope; the bytes come back as they are. Without a session: the sign-in page.
import { UUID } from '../../../../../../../../../lib/api-call.ts';
import { apiFetch, requireSession } from '../../../../../../../../../lib/session.ts';

const VERSION = /^[1-9]\d{0,5}$/u;

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; documentId: string; version: string }> },
) {
  const { id, documentId, version } = await context.params;
  if (!UUID.test(id) || !UUID.test(documentId) || !VERSION.test(version))
    return new Response(null, { status: 404 });
  const session = await requireSession(`/crm/deals/${id}/documents/${documentId}`);
  const response = await apiFetch(
    session,
    `/sales/documents/${documentId}/versions/${version}/pdf`,
  );
  if (!response.ok) return new Response(null, { status: response.status === 409 ? 409 : 404 });
  return new Response(response.body, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `inline; filename="document-${version}.pdf"`,
      'cache-control': 'no-store',
    },
  });
}
