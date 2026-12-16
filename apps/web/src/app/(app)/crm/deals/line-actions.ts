'use server';
// BFF actions of a deal's product lines (T-554): the API checks the scope, the version, the products
// and their prices; these check the shape and forward with the session's token.
import { revalidatePath } from 'next/cache';
import type {
  DealLines,
  ErpProduct,
  LineInput,
} from '../../../../features/crm/deal-lines-model.ts';
import { callApi, UUID, type Outcome } from '../../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;

const validLine = (line: LineInput) =>
  typeof line.product_id === 'string' &&
  line.product_id.length > 0 &&
  line.product_id.length <= 500 &&
  Number.isFinite(line.quantity) &&
  Number.isFinite(line.discount_percent);

export async function saveDealLines(input: {
  dealId: string;
  version: number;
  lines: LineInput[];
}): Promise<Outcome<DealLines>> {
  const valid =
    UUID.test(input.dealId) &&
    Number.isSafeInteger(input.version) &&
    Array.isArray(input.lines) &&
    input.lines.length <= 200 &&
    input.lines.every(validLine);
  if (!valid) return invalid;
  const outcome = await callApi<DealLines>(`/deals/${input.dealId}/lines`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'if-match': `"${String(input.version)}"` },
    body: JSON.stringify({ lines: input.lines }),
  });
  if (outcome.ok) revalidatePath(`/crm/deals/${input.dealId}`);
  return outcome;
}

export async function searchErpProducts(query: string): Promise<Outcome<{ items: ErpProduct[] }>> {
  if (typeof query !== 'string' || query.length > 100) return invalid;
  return callApi<{ items: ErpProduct[] }>(`/sales/erp-products?q=${encodeURIComponent(query)}`);
}
