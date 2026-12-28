// The PDF behind a customer link (T-542), passed through from the API's public route (which
// checks the signature and expiry, records the view and rate limits per visitor). Without a PDF a
// Persian page says why (T-624).
import { isLinkToken } from '../../../../features/crm/document-model.ts';
import { failurePage, upstreamFailurePage } from '../../../../lib/failure-page.ts';
import { publicApi } from '../../../../lib/public-api.ts';

export async function GET(_request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  if (!isLinkToken(token)) return failurePage(404);
  const response = await publicApi(`/sales/documents/${token}`).catch(() => null);
  if (!response?.ok) return upstreamFailurePage(response);
  return new Response(response.body, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': 'inline; filename="document.pdf"',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    },
  });
}
