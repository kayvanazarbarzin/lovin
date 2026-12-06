'use server';
// BFF actions of the knowledge page (T-310); the API checks `ai.knowledge.delete` and the scope.
import { callApi, UUID, type Outcome } from '../../../lib/api-call.ts';

export async function deleteDocument(id: string): Promise<Outcome<unknown>> {
  if (!UUID.test(id)) return { ok: false, status: 400, code: 'VALIDATION_FAILED' };
  return callApi(`/knowledge/documents/${id}`, { method: 'DELETE' });
}
