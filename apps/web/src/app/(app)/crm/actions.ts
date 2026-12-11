'use server';
// BFF actions of the account and contact pages (T-539). The API decides permission, scope and the
// version check (a stale version comes back as 412 VERSION_CONFLICT); these check the shape and
// forward with the session's token.
import { isKind, validInput, type CrmKind, type CrmRecord } from '../../../features/crm/model.ts';
import { callApi, post, UUID, type Outcome } from '../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;

export async function createRecord(kind: CrmKind, input: unknown): Promise<Outcome<CrmRecord>> {
  if (!isKind(kind) || !validInput(kind, input) || !input.name) return invalid;
  return callApi(`/${kind}`, post(input));
}

export async function updateRecord(
  kind: CrmKind,
  target: { id: string; version: number },
  input: unknown,
): Promise<Outcome<CrmRecord>> {
  const { id, version } = target;
  if (!isKind(kind) || !UUID.test(id) || !Number.isSafeInteger(version) || version < 0)
    return invalid;
  if (!validInput(kind, input)) return invalid;
  return callApi(`/${kind}/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/merge-patch+json', 'if-match': `"${version}"` },
    body: JSON.stringify(input),
  });
}
