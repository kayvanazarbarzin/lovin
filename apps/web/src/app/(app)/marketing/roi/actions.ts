'use server';
// BFF action of the ROI and campaign pages (T-506): recompute the tenant's attribution credits now
// (the API returns a refresh less than a minute old as is).
import { callApi, post, type Outcome } from '../../../../lib/api-call.ts';

export interface Refreshed {
  refreshed_at: string;
}

export async function refreshAttribution(): Promise<Outcome<Refreshed>> {
  return callApi('/reports/marketing/attribution/refresh', post());
}
