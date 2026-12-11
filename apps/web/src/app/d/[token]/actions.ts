'use server';
// The customer's acceptance of a quote or contract link (T-542): one POST to the API's public
// route, which records it once (a second try, an expired or superseded link → gone).
import { isLinkToken } from '../../../features/crm/document-model.ts';
import { publicApi } from '../../../lib/public-api.ts';

export type AcceptResult = 'accepted' | 'gone' | 'busy' | 'error';

export async function acceptDocument(token: string): Promise<AcceptResult> {
  if (typeof token !== 'string' || !isLinkToken(token)) return 'gone';
  const response = await publicApi(`/sales/documents/${token}/accept`, { method: 'POST' }).catch(
    () => null,
  );
  if (response?.status === 204) return 'accepted';
  if (response?.status === 404 || response?.status === 410) return 'gone';
  if (response?.status === 429) return 'busy';
  return 'error';
}
