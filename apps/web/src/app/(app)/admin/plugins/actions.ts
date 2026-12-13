'use server';
// BFF actions of plugin switches (T-545). The API checks the grant, the declared permissions, the
// scope and the second approver; these only shape the input.
import { revalidatePath } from 'next/cache';
import type { ChangeStatus, PluginGrant } from '../../../../features/plugins/model.ts';
import type { Done } from '../../../../features/users/model.ts';
import { callApi, post, UUID } from '../../../../lib/api-call.ts';

const PAGE = '/admin/plugins';
const PLUGIN_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*){1,3}$/u;
const PERMISSION = /^[a-z_]+\.[a-z_]+\.[a-z_]+$/u;
const SCOPES = new Set(['tenant', 'business_unit', 'team']);
const invalid = { ok: false, code: 'VALIDATION_FAILED' } as const;

const validPlugin = (id: string) =>
  typeof id === 'string' && id.length <= 100 && PLUGIN_ID.test(id);

const validGrant = (grant: PluginGrant) =>
  Array.isArray(grant?.permissions) &&
  grant.permissions.length > 0 &&
  grant.permissions.length <= 50 &&
  grant.permissions.every((key) => typeof key === 'string' && PERMISSION.test(key)) &&
  SCOPES.has(grant.scope_type) &&
  (grant.scope_type === 'tenant'
    ? grant.scope_id === null
    : typeof grant.scope_id === 'string' && UUID.test(grant.scope_id));

async function send(path: string, body?: unknown): Promise<Done<ChangeStatus>> {
  const outcome = await callApi<{ status: ChangeStatus }>(path, post(body));
  if (!outcome.ok) return { ok: false, code: outcome.code };
  revalidatePath(PAGE);
  return { ok: true, value: outcome.value.status };
}

export async function requestEnable(
  pluginId: string,
  grant: PluginGrant,
): Promise<Done<ChangeStatus>> {
  if (!validPlugin(pluginId) || !validGrant(grant)) return invalid;
  const { permissions, scope_type, scope_id } = grant;
  return send(`/admin/plugins/${pluginId}/enable`, { permissions, scope_type, scope_id });
}

export async function decideEnable(
  requestId: string,
  decision: 'approve' | 'reject',
): Promise<Done<ChangeStatus>> {
  if (!UUID.test(requestId) || (decision !== 'approve' && decision !== 'reject')) return invalid;
  return send(`/admin/plugins/requests/${requestId}/${decision}`);
}

export async function disablePlugin(pluginId: string): Promise<Done<ChangeStatus>> {
  if (!validPlugin(pluginId)) return invalid;
  return send(`/admin/plugins/${pluginId}/disable`);
}
