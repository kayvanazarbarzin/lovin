'use server';
// BFF actions of the quote and contract pages (T-542). The API decides every step (grants, scope,
// the version, the approval state); these check the shape and forward with the session's token.
// Sending returns only the link's token: the page builds the customer's address on this site.
import {
  isTemplate,
  tokenOf,
  type SalesDocument,
} from '../../../../features/crm/document-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;

export interface DocumentContent {
  paragraphs: string[];
  discount_percent: number;
}

export interface DocumentTarget {
  id: string;
  version: number;
}

const validContent = ({ paragraphs, discount_percent }: DocumentContent) =>
  Array.isArray(paragraphs) &&
  paragraphs.length >= 1 &&
  paragraphs.length <= 40 &&
  paragraphs.every((item) => typeof item === 'string' && item.length >= 1 && item.length <= 2500) &&
  typeof discount_percent === 'number' &&
  discount_percent >= 0 &&
  discount_percent <= 100;

const validTarget = ({ id, version }: DocumentTarget) =>
  UUID.test(id) && Number.isSafeInteger(version) && version >= 1;

const content = ({ paragraphs, discount_percent }: DocumentContent) => ({
  paragraphs,
  discount_percent,
});

export async function issueDocument(
  input: DocumentContent & { dealId: string; title: string; template: string; key: string },
): Promise<Outcome<SalesDocument>> {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!UUID.test(input.dealId) || !UUID.test(input.key) || !isTemplate(input.template))
    return invalid;
  if (!title || title.length > 200 || !validContent(input)) return invalid;
  const body = { deal_id: input.dealId, title, template_key: input.template, ...content(input) };
  const init = post(body);
  return callApi('/sales/documents', {
    ...init,
    headers: { ...(init.headers as Record<string, string>), 'idempotency-key': input.key },
  });
}

export async function reviseDocument(
  target: DocumentTarget,
  input: DocumentContent,
): Promise<Outcome<SalesDocument>> {
  if (!validTarget(target) || !validContent(input)) return invalid;
  return callApi(
    `/sales/documents/${target.id}/versions`,
    post({ version: target.version, ...content(input) }),
  );
}

export async function decideDocument(
  target: DocumentTarget,
  approved: boolean,
): Promise<Outcome<SalesDocument>> {
  if (!validTarget(target) || typeof approved !== 'boolean') return invalid;
  return callApi(
    `/sales/documents/${target.id}/approve`,
    post({ version: target.version, approved }),
  );
}

export async function sendDocument(
  target: DocumentTarget,
): Promise<Outcome<{ token: string; expires_at: string }>> {
  if (!validTarget(target)) return invalid;
  const outcome = await callApi<{ url: string; expires_at: string }>(
    `/sales/documents/${target.id}/send`,
    post({ version: target.version }),
  );
  if (!outcome.ok) return outcome;
  const token = tokenOf(outcome.value.url);
  if (!token) return { ok: false, status: 502, code: 'ERROR' };
  return { ok: true, value: { token, expires_at: outcome.value.expires_at } };
}
