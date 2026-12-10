'use server';
// BFF actions of AD group → role mappings (T-347). The API checks the grant, the group reference,
// the scope and the second approver; these only shape the input.
import { revalidatePath } from 'next/cache';
import type { Binding, Done } from '../../../../../features/users/model.ts';
import { callApi, post, UUID } from '../../../../../lib/api-call.ts';

type MappingStatus = 'applied' | 'pending_approval' | 'rejected';

const PAGE = '/admin/users/groups';
const SCOPES = new Set(['tenant', 'business_unit', 'team']);
const invalid = { ok: false, code: 'VALIDATION_FAILED' } as const;

const validBinding = (binding: Binding) =>
  UUID.test(binding?.role_id) &&
  SCOPES.has(binding.scope_type) &&
  (binding.scope_type === 'tenant'
    ? binding.scope_id === null
    : typeof binding.scope_id === 'string' && UUID.test(binding.scope_id));

async function send(path: string, body?: unknown): Promise<Done<MappingStatus>> {
  const outcome = await callApi<{ status: MappingStatus }>(path, post(body));
  if (!outcome.ok) return { ok: false, code: outcome.code };
  revalidatePath(PAGE);
  return { ok: true, value: outcome.value.status };
}

export async function addMapping(groupRef: string, binding: Binding): Promise<Done<MappingStatus>> {
  const group = typeof groupRef === 'string' ? groupRef.trim() : '';
  if (!group || group.length > 512 || !validBinding(binding)) return invalid;
  const { role_id, scope_type, scope_id } = binding;
  return send('/admin/group-mappings', { group_ref: group, role_id, scope_type, scope_id });
}

export async function removeMapping(id: string): Promise<Done<null>> {
  if (!UUID.test(id)) return invalid;
  const outcome = await callApi<unknown>(`/admin/group-mappings/${id}`, { method: 'DELETE' });
  if (!outcome.ok) return { ok: false, code: outcome.code };
  revalidatePath(PAGE);
  return { ok: true, value: null };
}

export async function decideMapping(
  requestId: string,
  decision: 'approve' | 'reject',
): Promise<Done<MappingStatus>> {
  if (!UUID.test(requestId) || (decision !== 'approve' && decision !== 'reject')) return invalid;
  return send(`/admin/group-mappings/requests/${requestId}/${decision}`);
}
