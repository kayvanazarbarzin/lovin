// PUT /admin/users/{id}/roles and its second approval (T-346). The body is the whole set of the
// user's direct bindings. A set that grants a role with a sensitive permission waits in
// `auth.change_request` for another iam.role.manage holder (security README rule 2, ADR-003 §8);
// anything else applies at once. Nobody changes or approves their own bindings.
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import { applyBindings, auditBindings, type Caller, type Diff } from './binding-store.ts';
import {
  bindingEtag,
  bindingKey,
  CHANGE_KIND,
  currentBindings,
  findUser,
  isBreakGlass,
  pendingChange,
  roleChoices,
  scopeChoices,
  type BindingRow,
} from './bindings.ts';
import type { BindingInput } from './user-schema.ts';

type Refusal = { kind: 'refused'; status: 403 | 404 | 409 | 412 | 422; code: string };
export type ChangeOutcome =
  { kind: 'done'; status: 'applied' | 'pending_approval'; requestId: string | null } | Refusal;

const refused = (status: Refusal['status'], code: string): Refusal => ({
  kind: 'refused',
  status,
  code,
});

/** The target user, locked against concurrent role changes, or why it may not be changed. */
async function lockTarget(tx: PoolClient, caller: Caller, userId: string) {
  const tenantId = caller.access.tenantId;
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('iam.roles:' || $1, 0))", [userId]);
  const user = await findUser(tx, tenantId, userId);
  if (!user) return refused(404, 'USER_NOT_FOUND');
  if (user.id === caller.actorId) return refused(403, 'SELF_ROLE_CHANGE');
  if (await isBreakGlass(tx, tenantId, user)) return refused(409, 'BREAK_GLASS_FIXED');
  return user;
}

/** null when every role and scope exists in the tenant; otherwise the refusal. */
async function checkBindings(tx: PoolClient, tenantId: string, wanted: readonly BindingInput[]) {
  if (new Set(wanted.map(bindingKey)).size !== wanted.length)
    return refused(422, 'DUPLICATE_BINDING');
  const roles = await roleChoices(tx, tenantId);
  const scopes = await scopeChoices(tx, tenantId);
  const roleIds = new Set(roles.map((role) => role.id));
  if (wanted.some((binding) => !roleIds.has(binding.role_id))) return refused(422, 'UNKNOWN_ROLE');
  const units = new Set(scopes.business_units.map((unit) => unit.id));
  const teams = new Set(scopes.teams.map((team) => team.id));
  const known = (binding: BindingInput) =>
    binding.scope_type === 'tenant' ||
    (binding.scope_type === 'business_unit' ? units : teams).has(binding.scope_id ?? '');
  if (!wanted.every(known)) return refused(422, 'UNKNOWN_SCOPE');
  return { sensitive: new Set(roles.filter((role) => role.sensitive).map((role) => role.id)) };
}

function diff(current: readonly BindingRow[], wanted: readonly BindingInput[]): Diff {
  const wantedKeys = new Set(wanted.map(bindingKey));
  const currentKeys = new Set(current.map(bindingKey));
  return {
    added: wanted.filter((binding) => !currentKeys.has(bindingKey(binding))),
    removed: current.filter((row) => !wantedKeys.has(bindingKey(row))),
  };
}

const expire = (tx: PoolClient, requestId: string) =>
  tx.query("UPDATE auth.change_request SET status = 'expired', decided_at = now() WHERE id = $1", [
    requestId,
  ]);

export interface RoleChange {
  userId: string;
  bindings: BindingInput[];
  etag: string;
}

export function changeRoles(pool: Pool, caller: Caller, input: RoleChange) {
  return transaction(pool, async (tx): Promise<ChangeOutcome> => {
    const tenantId = caller.access.tenantId;
    const user = await lockTarget(tx, caller, input.userId);
    if ('kind' in user) return user;
    const current = await currentBindings(tx, tenantId, user.id);
    if (bindingEtag(current) !== input.etag) return refused(412, 'BINDINGS_CHANGED');
    const checked = await checkBindings(tx, tenantId, input.bindings);
    if ('kind' in checked) return checked;
    // A newer edit replaces a request still waiting for approval.
    const waiting = await pendingChange(tx, tenantId, user.id);
    if (waiting) await expire(tx, waiting.id);
    const change = diff(current, input.bindings);
    const context = { tx, caller, userId: user.id };
    if (!change.added.some((binding) => checked.sensitive.has(binding.role_id))) {
      await applyBindings(context, change, null);
      return { kind: 'done', status: 'applied', requestId: null };
    }
    const payload = { user_id: user.id, base: bindingEtag(current), bindings: input.bindings };
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO auth.change_request (tenant_id, kind, payload, requested_by)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [tenantId, CHANGE_KIND, JSON.stringify(payload), caller.actorId],
    );
    const requestId = rows[0]?.id ?? '';
    await auditBindings(context, change, { status: 'pending', requestId });
    return { kind: 'done', status: 'pending_approval', requestId };
  });
}

export function approveRoles(
  pool: Pool,
  caller: Caller,
  input: { userId: string; requestId: string },
) {
  return transaction(pool, async (tx): Promise<ChangeOutcome> => {
    const tenantId = caller.access.tenantId;
    const user = await lockTarget(tx, caller, input.userId);
    if ('kind' in user) return user;
    const request = await pendingChange(tx, tenantId, user.id);
    if (request?.id !== input.requestId) return refused(404, 'REQUEST_NOT_FOUND');
    if (request.requested_by === caller.actorId) return refused(403, 'SECOND_APPROVER_REQUIRED');
    const current = await currentBindings(tx, tenantId, user.id);
    const checked = await checkBindings(tx, tenantId, request.payload.bindings);
    if (bindingEtag(current) !== request.payload.base || 'kind' in checked) {
      await expire(tx, request.id);
      return refused(409, 'REQUEST_STALE');
    }
    await tx.query(
      `UPDATE auth.change_request SET status = 'applied', approved_by = $2, decided_at = now()
        WHERE id = $1`,
      [request.id, caller.actorId],
    );
    const change = diff(current, request.payload.bindings);
    await applyBindings({ tx, caller, userId: user.id }, change, request.id);
    return { kind: 'done', status: 'applied', requestId: request.id };
  });
}
