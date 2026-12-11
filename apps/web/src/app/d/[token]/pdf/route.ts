// The PDF behind a customer link (T-542), passed through from the API's public route (which
// checks the signature and expiry, records the view and rate limits per visitor).
import { isLinkToken } from '../../../../features/crm/document-model.ts';
import { publicApi } from '../../../../lib/public-api.ts';

export async function GET(_request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  if (!isLinkToken(token)) return new Response(null, { status: 404 });
  const response = await publicApi(`/sales/documents/${token}`).catch(() => null);
  if (!response?.ok) {
    const status = response?.status === 410 || response?.status === 429 ? response.status : 404;
    return new Response(null, { status });
  }
  return new Response(response.body, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': 'inline; filename="document.pdf"',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    },
  });
}
