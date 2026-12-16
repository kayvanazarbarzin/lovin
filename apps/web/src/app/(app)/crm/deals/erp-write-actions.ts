'use server';
// BFF action of a deal's ERP send (T-553): the API checks the scope, that the deal is won, has lines
// and a contact, and that no request is open; this checks the shape and forwards the session.
import { revalidatePath } from 'next/cache';
import type { ErpWrite } from '../../../../features/sales/erp-write-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

export async function requestErpWrite(dealId: string): Promise<Outcome<ErpWrite>> {
  if (typeof dealId !== 'string' || !UUID.test(dealId))
    return { ok: false, status: 400, code: 'VALIDATION_FAILED' };
  const outcome = await callApi<ErpWrite>(`/deals/${dealId}/erp-writes`, post());
  if (outcome.ok) revalidatePath(`/crm/deals/${dealId}`);
  return outcome;
}
