// Enabling a plugin for a tenant (T-545; ADR-012 §4, ADR-003 §8 dual approval): a tenant-wide
// iam.role.manage holder asks for some of the manifest's permissions and one scope; another holder
// approves, which writes the binding and creates the plugin's Keycloak client. Disabling applies at
// once and drops a waiting request. iam, admin and sensitive permissions (the matrix's `sensitive`
// column: approvals, exports, recordings, …) are never granted to a plugin: a second human approver
// must stay human (ADR-003 §8).
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import { closeChangeRequest, openChangeRequest } from '../iam/index.ts';
import { audit, grantPlugin, revokePlugin, type Caller } from './grant.ts';
import {
  ENABLE_KIND,
  findPlugin,
  findRequest,
  pendingFor,
  type InstalledPlugin,
} from './registry.ts';
import type { EnableInput } from './schema.ts';

export interface PluginDirectory {
  savePluginClient(client: {
    clientId: string;
    name: string;
    tenantId: string;
    jwk: object;
  }): Promise<void>;
  removePluginClient(clientId: string): Promise<void>;
}

export type Refusal = { kind: 'refused'; status: 403 | 404 | 409 | 422 | 503; code: string };
export type ChangeOutcome =
  | { kind: 'done'; status: 'pending_approval' | 'applied' | 'rejected'; requestId: string | null }
  | Refusal;

const refused = (status: Refusal['status'], code: string): Refusal => ({
  kind: 'refused',
  status,
  code,
});

/** Thrown inside the transaction so nothing is written when Keycloak refuses or is down. */
class DirectoryUnavailableError extends Error {}

/** Serializes request, approval, rejection, disable and client removal per tenant. */
export const lock = (tx: Pick<PoolClient, 'query'>, tenantId: string) =>
  tx.query("SELECT pg_advisory_xact_lock(hashtextextended('plugins:' || $1, 0))", [tenantId]);

async function scopeExists(tx: PoolClient, tenantId: string, grant: EnableInput) {
  if (grant.scope_type === 'tenant') return true;
  const table = grant.scope_type === 'team' ? 'orgs.team' : 'orgs.business_unit';
  const { rows } = await tx.query(`SELECT 1 FROM ${table} WHERE tenant_id = $1 AND id = $2`, [
    tenantId,
    grant.scope_id,
  ]);
  return rows.length > 0;
}

async function checkGrant(
  tx: PoolClient,
  tenantId: string,
  input: { plugin: InstalledPlugin | null; grant: EnableInput },
): Promise<Refusal | null> {
  const { plugin, grant } = input;
  if (!plugin) return refused(404, 'PLUGIN_NOT_FOUND');
  if (grant.permissions.some((key) => key.startsWith('iam.') || key.startsWith('admin.')))
    return refused(403, 'PERMISSION_NOT_ALLOWED');
  if (grant.permissions.some((key) => !plugin.permissions.includes(key)))
    return refused(422, 'PERMISSION_NOT_DECLARED');
  const { rows } = await tx.query<{ known: number; sensitive: number }>(
    `SELECT count(*)::int AS known, count(*) FILTER (WHERE sensitive)::int AS sensitive
       FROM auth.permission WHERE key = ANY($1::text[])`,
    [grant.permissions],
  );
  if (rows[0]?.known !== grant.permissions.length) return refused(422, 'UNKNOWN_PERMISSION');
  if (rows[0].sensitive > 0) return refused(403, 'PERMISSION_NOT_ALLOWED');
  if (!(await scopeExists(tx, tenantId, grant))) return refused(422, 'UNKNOWN_SCOPE');
  return null;
}

export function requestEnable(
  pool: Pool,
  caller: Caller,
  input: { pluginId: string; grant: EnableInput },
) {
  return transaction(pool, async (tx): Promise<ChangeOutcome> => {
    const tenantId = caller.access.tenantId;
    await lock(tx, tenantId);
    const plugin = await findPlugin(tx, input.pluginId);
    const refusal = await checkGrant(tx, tenantId, { plugin, grant: input.grant });
    if (refusal) return refusal;
    if (await pendingFor(tx, tenantId, input.pluginId)) return refused(409, 'REQUEST_PENDING');
    const requestId = await openChangeRequest(tx, {
      tenantId,
      kind: ENABLE_KIND,
      payload: { plugin_id: input.pluginId, ...input.grant },
      requestedBy: caller.actorId,
    });
    const changes = { ...input.grant, request_id: requestId, status: 'pending' };
    await audit(tx, caller, { action: 'plugin.enable', pluginId: input.pluginId, changes });
    return { kind: 'done', status: 'pending_approval', requestId };
  });
}

const decide = (
  tx: PoolClient,
  caller: Caller,
  input: { id: string; status: 'applied' | 'rejected' | 'expired' },
) => closeChangeRequest(tx, { ...input, decidedBy: caller.actorId });

async function approve(
  tx: PoolClient,
  caller: Caller,
  input: { requestId: string; directory: PluginDirectory },
) {
  const tenantId = caller.access.tenantId;
  await lock(tx, tenantId);
  const request = await findRequest(tx, tenantId, input.requestId);
  if (!request) return refused(404, 'REQUEST_NOT_FOUND');
  if (request.requested_by === caller.actorId) return refused(403, 'SECOND_APPROVER_REQUIRED');
  const { plugin_id: pluginId, ...grant } = request.payload;
  // FOR SHARE: a reinstall (pnpm plugin:install) waits, or this approval sees its manifest.
  const plugin = await findPlugin(tx, pluginId, { lock: true });
  if (!plugin || (await checkGrant(tx, tenantId, { plugin, grant }))) {
    await decide(tx, caller, { id: request.id, status: 'expired' });
    return refused(409, 'REQUEST_STALE');
  }
  const clientId = await grantPlugin(tx, caller, {
    plugin,
    grant,
    requestedBy: request.requested_by,
  });
  await decide(tx, caller, { id: request.id, status: 'applied' });
  const changes = { ...grant, request_id: request.id, status: 'applied', client_id: clientId };
  await audit(tx, caller, { action: 'plugin.approve', pluginId, changes });
  const client = { clientId, name: `Lavin plugin ${plugin.id}`, tenantId, jwk: plugin.client_jwk };
  await input.directory.savePluginClient(client).catch((error: unknown) => {
    throw new DirectoryUnavailableError('plugin client not saved', { cause: error });
  });
  return { kind: 'done', status: 'applied', requestId: request.id } as const;
}

export async function approveEnable(
  pool: Pool,
  caller: Caller,
  input: { requestId: string; directory: PluginDirectory | null },
): Promise<ChangeOutcome> {
  const directory = input.directory;
  if (!directory) return refused(503, 'DIRECTORY_NOT_CONFIGURED');
  try {
    return await transaction(pool, (tx) => approve(tx, caller, { ...input, directory }));
  } catch (error) {
    if (error instanceof DirectoryUnavailableError) return refused(503, 'DIRECTORY_UNAVAILABLE');
    throw error;
  }
}

/** Any holder may turn a request down, the requester included (withdraw). */
export function rejectEnable(pool: Pool, caller: Caller, requestId: string) {
  return transaction(pool, async (tx): Promise<ChangeOutcome> => {
    await lock(tx, caller.access.tenantId);
    const request = await findRequest(tx, caller.access.tenantId, requestId);
    if (!request) return refused(404, 'REQUEST_NOT_FOUND');
    await decide(tx, caller, { id: request.id, status: 'rejected' });
    const changes = { request_id: request.id, status: 'rejected' };
    await audit(tx, caller, {
      action: 'plugin.reject',
      pluginId: request.payload.plugin_id,
      changes,
    });
    return { kind: 'done', status: 'rejected', requestId: request.id };
  });
}

/** Removes the binding at once and drops a waiting request; a consumer of plugin.disabled.v1 then
 * removes the Keycloak client (clients.ts). */
export function disablePlugin(pool: Pool, caller: Caller, pluginId: string) {
  return transaction(pool, async (tx): Promise<ChangeOutcome> => {
    await lock(tx, caller.access.tenantId);
    if (!(await findPlugin(tx, pluginId))) return refused(404, 'PLUGIN_NOT_FOUND');
    const clientId = await revokePlugin(tx, caller, pluginId);
    if (!clientId) return refused(409, 'PLUGIN_NOT_ENABLED');
    const waiting = await pendingFor(tx, caller.access.tenantId, pluginId);
    if (waiting) await decide(tx, caller, { id: waiting, status: 'expired' });
    const changes = { client_id: clientId, status: 'applied', expired_request_id: waiting };
    await audit(tx, caller, { action: 'plugin.disable', pluginId, changes });
    return { kind: 'done', status: 'applied', requestId: null };
  });
}
