'use server';
// BFF action of the SEO report (T-512): re-run the tenant's audit now; the API checks the flag and
// `marketing.campaign.edit`.
import { callApi, post, type Outcome } from '../../../../lib/api-call.ts';

export async function rerunSeoAudit(): Promise<Outcome<{ audited_at: string | null }>> {
  return callApi('/marketing/seo/audit', post());
}
