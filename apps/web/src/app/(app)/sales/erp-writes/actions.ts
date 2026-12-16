'use server';
// BFF actions of the ERP send approvals (T-553): the API checks `sales.erp_write.approve` on the
// deal, that the caller did not ask for it and that it is still pending; these check the shape.
import { revalidatePath } from 'next/cache';
import type { ErpWrite } from '../../../../features/sales/erp-write-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;

async function decide(path: string, body?: unknown): Promise<Outcome<ErpWrite>> {
  const outcome = await callApi<ErpWrite>(path, post(body));
  if (outcome.ok) revalidatePath('/sales/erp-writes');
  return outcome;
}

export async function approveErpWrite(id: string): Promise<Outcome<ErpWrite>> {
  if (typeof id !== 'string' || !UUID.test(id)) return invalid;
  return decide(`/sales/erp-writes/${id}/approve`);
}

export async function rejectErpWrite(id: string, reason: string): Promise<Outcome<ErpWrite>> {
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (typeof id !== 'string' || !UUID.test(id) || text.length < 1 || text.length > 500)
    return invalid;
  return decide(`/sales/erp-writes/${id}/reject`, { reason: text });
}
