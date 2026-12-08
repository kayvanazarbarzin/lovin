'use server';
// BFF actions of the asset library (T-314): a short-lived download link and delete. The API
// decides permission and unit scope.
import { callApi, UUID, type Outcome } from '../../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;

export async function assetLink(id: string): Promise<Outcome<{ url: string }>> {
  if (!UUID.test(id)) return invalid;
  return callApi(`/assets/${id}/url`);
}

export async function removeAsset(id: string): Promise<Outcome<null>> {
  if (!UUID.test(id)) return invalid;
  return callApi(`/assets/${id}`, { method: 'DELETE' });
}
