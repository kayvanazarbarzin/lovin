'use server';
// BFF actions of the ads page (T-505): they check the shape and forward with the session's token;
// the API decides scope, currency and every rule. A CSV import goes as the file's text.
import {
  adAccountBody,
  adSetBody,
  type AdAccount,
  type AdAccountForm,
  type AdSet,
  type AdSetForm,
} from '../../../../features/marketing/ads-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';
import { apiFetch, currentSession } from '../../../../lib/session.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;
const MAX_FILE = 1_048_576;

export async function createAdAccount(form: AdAccountForm): Promise<Outcome<AdAccount>> {
  const body = adAccountBody(form);
  return body.ok ? callApi('/marketing/ad-accounts', post(body.value)) : invalid;
}

export async function createAdSet(form: AdSetForm): Promise<Outcome<AdSet>> {
  const body = adSetBody(form);
  return body.ok ? callApi('/marketing/ad-sets', post(body.value)) : invalid;
}

export interface ImportResult {
  rows: number;
  changed: number;
}

export type ImportOutcome =
  | { ok: true; value: ImportResult }
  | { ok: false; status: number; code: string; errors?: { path: string; message: string }[] };

/** Sends a platform CSV; row problems come back as `/rows/<row>/<column>` paths. */
export async function importAdFigures(accountId: string, text: string): Promise<ImportOutcome> {
  if (!UUID.test(accountId) || typeof text !== 'string' || text.length > MAX_FILE) return invalid;
  const session = await currentSession();
  if (!session) return { ok: false, status: 401, code: 'AUTHZ_DENIED' };
  const response = await apiFetch(session, `/marketing/ad-accounts/${accountId}/import`, {
    method: 'POST',
    headers: { 'content-type': 'text/csv' },
    body: text,
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.ok) return { ok: true, value: body as unknown as ImportResult };
  const code = typeof body['code'] === 'string' ? body['code'] : 'ERROR';
  const errors = Array.isArray(body['errors'])
    ? (body['errors'] as { path: string; message: string }[]).slice(0, 20)
    : undefined;
  return { ok: false, status: response.status, code, ...(errors ? { errors } : {}) };
}
