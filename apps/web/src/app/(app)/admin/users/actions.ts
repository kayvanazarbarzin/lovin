'use server';
// BFF actions of the users pages (T-346): the role editor and the user picker. The API checks the
// grant, the scope, the second approver and the ETag; these only shape the input.
import { revalidatePath } from 'next/cache';
import type { Binding, RoleOutcome, UserSummary } from '../../../../features/users/model.ts';
import { callApi, post, UUID } from '../../../../lib/api-call.ts';

const SCOPES = new Set(['tenant', 'business_unit', 'team']);
const ETAG = /^[A-Za-z0-9_-]{8,64}$/u;
const invalid = { ok: false, code: 'VALIDATION_FAILED' } as const;

const validBinding = (binding: Binding) =>
  UUID.test(binding.role_id) &&
  SCOPES.has(binding.scope_type) &&
  (binding.scope_type === 'tenant'
    ? binding.scope_id === null
    : typeof binding.scope_id === 'string' && UUID.test(binding.scope_id));

export async function saveRoles(
  userId: string,
  etag: string,
  bindings: Binding[],
): Promise<RoleOutcome> {
  if (!UUID.test(userId) || !ETAG.test(etag) || !Array.isArray(bindings)) return invalid;
  if (bindings.length > 50 || !bindings.every(validBinding)) return invalid;
  const body = bindings.map(({ role_id, scope_type, scope_id }) => ({
    role_id,
    scope_type,
    scope_id,
  }));
  const outcome = await callApi<{ status: 'applied' | 'pending_approval' }>(
    `/admin/users/${userId}/roles`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'if-match': `"${etag}"` },
      body: JSON.stringify({ bindings: body }),
    },
  );
  if (!outcome.ok) return { ok: false, code: outcome.code };
  revalidatePath(`/admin/users/${userId}`);
  return { ok: true, status: outcome.value.status };
}

export async function approveRoles(userId: string, requestId: string): Promise<RoleOutcome> {
  if (!UUID.test(userId) || !UUID.test(requestId)) return invalid;
  const outcome = await callApi<{ status: 'applied' }>(
    `/admin/users/${userId}/roles/approve`,
    post({ request_id: requestId }),
  );
  if (!outcome.ok) return { ok: false, code: outcome.code };
  revalidatePath(`/admin/users/${userId}`);
  return { ok: true, status: 'applied' };
}

/** The user picker: up to 10 matches in the caller's `iam.user.read` scope; none when refused. */
export async function searchUsers(query: string): Promise<UserSummary[]> {
  const q = typeof query === 'string' ? query.trim().slice(0, 100) : '';
  if (!q) return [];
  const outcome = await callApi<{ items: UserSummary[] }>(
    `/admin/users?limit=10&q=${encodeURIComponent(q)}`,
  );
  return outcome.ok ? outcome.value.items : [];
}

/** Display names of these profile ids (id → name); unknown or refused ids are left out. */
export async function userNames(ids: string[]): Promise<Record<string, string>> {
  const wanted = [...new Set(Array.isArray(ids) ? ids : [])].filter((id) => UUID.test(id));
  if (wanted.length === 0) return {};
  const outcome = await callApi<{ items: UserSummary[] }>(
    `/admin/users?limit=100&ids=${wanted.slice(0, 100).join(',')}`,
  );
  if (!outcome.ok) return {};
  return Object.fromEntries(outcome.value.items.map((user) => [user.id, user.display_name]));
}
