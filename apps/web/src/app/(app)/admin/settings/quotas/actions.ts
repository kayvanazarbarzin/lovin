'use server';
// BFF actions of the quota page (T-503). The API checks the permissions, the team scope, the owner,
// overlaps and the version; these check the shape and forward with the session's token.
import { revalidatePath } from 'next/cache';
import {
  validQuota,
  validQuotaPatch,
  validTerritory,
  type Quota,
  type QuotaInput,
  type QuotaPatch,
  type Territory,
} from '../../../../../features/sales/quota-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../../lib/api-call.ts';

const page = '/admin/settings/quotas';
const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;

async function refreshed<T>(outcome: Promise<Outcome<T>>) {
  const result = await outcome;
  if (result.ok) revalidatePath(page);
  return result;
}

export async function createTerritory(input: {
  name: string;
  group_ids: string[];
}): Promise<Outcome<Territory>> {
  if (!validTerritory(input)) return invalid;
  return refreshed(callApi('/sales/territories', post(input)));
}

/** Renames a territory or replaces its groups at the version the page showed (stale → 412). */
export async function updateTerritory(
  target: { id: string; version: number },
  input: { name: string; group_ids: string[] },
): Promise<Outcome<Territory>> {
  const shaped = UUID.test(target.id) && Number.isSafeInteger(target.version);
  if (!shaped || !validTerritory(input)) return invalid;
  return refreshed(
    callApi(`/sales/territories/${target.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'if-match': `"${target.version}"` },
      body: JSON.stringify(input),
    }),
  );
}

export async function createQuota(input: QuotaInput): Promise<Outcome<Quota>> {
  if (!validQuota(input)) return invalid;
  return refreshed(callApi('/sales/quotas', post(input)));
}

/** A quota's new period and amount at the version the page showed (stale → 412, overlap → 409). */
export async function updateQuota(
  target: { id: string; version: number },
  patch: QuotaPatch,
): Promise<Outcome<Quota>> {
  const shaped = UUID.test(target.id) && Number.isSafeInteger(target.version);
  if (!shaped || !validQuotaPatch(patch)) return invalid;
  const { kind, year, number } = patch.period;
  const body = { period: { kind, year, number }, target_amount: patch.target_amount };
  return refreshed(
    callApi(`/sales/quotas/${target.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'if-match': `"${target.version}"` },
      body: JSON.stringify(body),
    }),
  );
}

export async function removeItem(
  kind: 'territories' | 'quotas',
  target: { id: string; version: number },
): Promise<Outcome<unknown>> {
  const shaped =
    (kind === 'territories' || kind === 'quotas') &&
    UUID.test(target.id) &&
    Number.isSafeInteger(target.version);
  if (!shaped) return invalid;
  return refreshed(
    callApi(`/sales/${kind}/${target.id}`, {
      method: 'DELETE',
      headers: { 'if-match': `"${target.version}"` },
    }),
  );
}
