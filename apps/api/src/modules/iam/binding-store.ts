// Writes of a role change (T-346), always inside the caller's transaction: binding rows, one audit
// row per granted or revoked binding, and `authz.changed.v1` (record.ts).
import type { PoolClient } from 'pg';
import type { BindingRow } from './bindings.ts';
import { auditIam, authzChanged, type Caller } from './record.ts';
import type { BindingInput } from './user-schema.ts';

/** `aggregate_type` of the events of this module: the aggregate is a user's binding set. */
export const BINDING_AGGREGATE = 'role_binding';
export type { Caller } from './record.ts';

export interface Diff {
  added: BindingInput[];
  removed: BindingRow[];
}

interface Context {
  tx: PoolClient;
  caller: Caller;
  userId: string;
}

type Binding = Pick<BindingRow, 'role_id' | 'scope_type' | 'scope_id'>;

async function audit(context: Context, action: string, changes: Record<string, unknown>) {
  const entity = { type: 'user_profile', id: context.userId } as const;
  await auditIam(context.tx, context.caller, { action, entity, changes });
}

export async function auditBindings(
  context: Context,
  change: Diff,
  state: { status: 'pending' | 'applied'; requestId: string | null },
) {
  const row = (binding: Binding) => ({
    role_id: binding.role_id,
    scope_type: binding.scope_type,
    scope_id: binding.scope_id,
    status: state.status,
    request_id: state.requestId,
  });
  for (const binding of change.added) await audit(context, 'iam.role.grant', row(binding));
  for (const binding of change.removed) await audit(context, 'iam.role.revoke', row(binding));
}

export async function applyBindings(context: Context, change: Diff, requestId: string | null) {
  const { tx, caller, userId } = context;
  const tenantId = caller.access.tenantId;
  if (change.removed.length > 0)
    await tx.query('DELETE FROM auth.role_binding WHERE tenant_id = $1 AND id = ANY($2::uuid[])', [
      tenantId,
      change.removed.map((row) => row.id),
    ]);
  for (const binding of change.added) {
    await tx.query(
      `INSERT INTO auth.role_binding
         (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id, granted_by)
       VALUES ($1, 'user', $2, $3, $4::auth.scope_type, $5, $6)`,
      [tenantId, userId, binding.role_id, binding.scope_type, binding.scope_id, caller.actorId],
    );
  }
  if (requestId)
    await audit(context, 'iam.role.approve', { request_id: requestId, status: 'applied' });
  await auditBindings(context, change, { status: 'applied', requestId });
  if (change.added.length === 0 && change.removed.length === 0) return;
  await authzChanged(tx, caller, { type: BINDING_AGGREGATE, id: userId });
}
