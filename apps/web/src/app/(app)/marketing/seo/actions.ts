'use server';
// BFF actions of the SEO report (T-512, T-513): re-run the tenant's audit now and set a page's
// keywords; the API checks the flag and `marketing.campaign.edit`.
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

export async function rerunSeoAudit(): Promise<Outcome<{ audited_at: string | null }>> {
  return callApi('/marketing/seo/audit', post());
}

/** Keywords of one page, comma- (Latin or Persian) or line-separated; the API normalizes them. */
export async function saveSeoKeywords(
  leadFormId: string,
  text: string,
): Promise<Outcome<{ items: unknown[] }>> {
  if (!UUID.test(leadFormId) || typeof text !== 'string' || text.length > 2500)
    return { ok: false, status: 400, code: 'VALIDATION_FAILED' };
  const keywords = text
    .split(/[,،\n]/u)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 20);
  return callApi(`/marketing/seo/pages/${leadFormId}/keywords`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ keywords }),
  });
}
