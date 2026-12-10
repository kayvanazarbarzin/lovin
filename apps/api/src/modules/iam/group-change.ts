// Changes of AD group → role mappings (T-347). A mapping to a role with a sensitive permission
// grants it to everyone in the group, so it waits for another iam.group.map holder (security
// README rule 2, ADR-003 §8); other mappings and every removal apply at once. Each change is
// audited and emits `authz.changed.v1` (aggregate `group_role_mapping`).
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import {
  findMapping,
  findRequest,
  MAPPING_KIND,
  mappingExists,
  samePending,
  type MappingRequest,
} from './group-mappings.ts';
import type { MappingInput } from './group-schema.ts';
import { auditIam, authzChanged, refused, type Caller, type Refusal } from './record.ts';
import { checkBindings } from './role-change.ts';

export const MAPPING_AGGREGATE = 'group_role_mapping';

export type MappingOutcome =
  | {
      kind: 'done';
      status: 'applied' | 'pending_approval' | 'rejected';
      id: string | null;
      requestId: string | null;
    }
  | Refusal;

/** One change at a time per tenant: the duplicate checks below stay true until commit. */
const lock = (tx: PoolClient, caller: Caller) =>
  tx.query("SELECT pg_advisory_xact_lock(hashtextextended('iam.groups:' || $1, 0))", [
    caller.access.tenantId,
  ]);

const mappingChanges = (mapping: MappingInput, status: string, requestId: string | null) => ({
  group_ref: mapping.group_ref,
  role_id: mapping.role_id,
  scope_type: mapping.scope_type,
  scope_id: mapping.scope_id,
  status,
  request_id: requestId,
});

async function insertMapping(tx: PoolClient, caller: Caller, mapping: MappingInput) {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO auth.group_role_mapping (tenant_id, group_ref, role_id, scope_type, scope_id)
     VALUES ($1, $2, $3, $4::auth.scope_type, $5) ON CONFLICT DO NOTHING RETURNING id`,
    [
      caller.access.tenantId,
      mapping.group_ref,
      mapping.role_id,
      mapping.scope_type,
      mapping.scope_id,
    ],
  );
  return rows[0]?.id ?? null;
}

async function applyMapping(
  tx: PoolClient,
  caller: Caller,
  input: { mapping: MappingInput; requestId: string | null },
): Promise<MappingOutcome> {
  const id = await insertMapping(tx, caller, input.mapping);
  if (!id) return refused(409, 'MAPPING_EXISTS');
  const entity = { type: MAPPING_AGGREGATE, id } as const;
  const changes = mappingChanges(input.mapping, 'applied', input.requestId);
  await auditIam(tx, caller, { action: 'iam.group.map', entity, changes });
  await authzChanged(tx, caller, { type: MAPPING_AGGREGATE, id });
  return { kind: 'done', status: 'applied', id, requestId: input.requestId };
}

export function createMapping(pool: Pool, caller: Caller, mapping: MappingInput) {
  return transaction(pool, async (tx): Promise<MappingOutcome> => {
    await lock(tx, caller);
    const checked = await checkBindings(tx, caller.access.tenantId, [mapping]);
    if ('kind' in checked) return checked;
    if (!checked.sensitive.has(mapping.role_id))
      return applyMapping(tx, caller, { mapping, requestId: null });
    if (await mappingExists(tx, caller.access.tenantId, mapping))
      return refused(409, 'MAPPING_EXISTS');
    if (await samePending(tx, caller.access.tenantId, mapping))
      return refused(409, 'REQUEST_PENDING');
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO auth.change_request (tenant_id, kind, payload, requested_by)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [caller.access.tenantId, MAPPING_KIND, JSON.stringify(mapping), caller.actorId],
    );
    const requestId = rows[0]?.id ?? '';
    const entity = { type: MAPPING_AGGREGATE, id: null } as const;
    const changes = mappingChanges(mapping, 'pending', requestId);
    await auditIam(tx, caller, { action: 'iam.group.map', entity, changes });
    return { kind: 'done', status: 'pending_approval', id: null, requestId };
  });
}

export function deleteMapping(pool: Pool, caller: Caller, mappingId: string) {
  return transaction(pool, async (tx): Promise<MappingOutcome | null> => {
    await lock(tx, caller);
    const mapping = await findMapping(tx, caller.access.tenantId, mappingId);
    if (!mapping) return refused(404, 'MAPPING_NOT_FOUND');
    await tx.query('DELETE FROM auth.group_role_mapping WHERE id = $1', [mapping.id]);
    const entity = { type: MAPPING_AGGREGATE, id: mapping.id } as const;
    const changes = mappingChanges(mapping, 'applied', null);
    await auditIam(tx, caller, { action: 'iam.group.unmap', entity, changes });
    await authzChanged(tx, caller, { type: MAPPING_AGGREGATE, id: mapping.id });
    return null;
  });
}

async function decide(
  tx: PoolClient,
  caller: Caller,
  input: { request: MappingRequest; status: 'applied' | 'rejected' | 'expired' },
) {
  await tx.query(
    `UPDATE auth.change_request SET status = $2, decided_at = now(),
            approved_by = CASE WHEN $2 = 'applied' THEN $3::uuid END
      WHERE id = $1`,
    [input.request.id, input.status, caller.actorId],
  );
}

export function approveMapping(pool: Pool, caller: Caller, requestId: string) {
  return transaction(pool, async (tx): Promise<MappingOutcome> => {
    await lock(tx, caller);
    const request = await findRequest(tx, caller.access.tenantId, requestId);
    if (!request) return refused(404, 'REQUEST_NOT_FOUND');
    if (request.requested_by === caller.actorId) return refused(403, 'SECOND_APPROVER_REQUIRED');
    const checked = await checkBindings(tx, caller.access.tenantId, [request.payload]);
    const id = 'kind' in checked ? null : await insertMapping(tx, caller, request.payload);
    // The role or scope is gone, or the same mapping was added meanwhile.
    if (!id) {
      await decide(tx, caller, { request, status: 'expired' });
      return refused(409, 'REQUEST_STALE');
    }
    await decide(tx, caller, { request, status: 'applied' });
    const entity = { type: MAPPING_AGGREGATE, id } as const;
    const changes = { request_id: request.id, status: 'applied' };
    await auditIam(tx, caller, { action: 'iam.group.approve', entity, changes });
    const mapped = mappingChanges(request.payload, 'applied', request.id);
    await auditIam(tx, caller, { action: 'iam.group.map', entity, changes: mapped });
    await authzChanged(tx, caller, { type: MAPPING_AGGREGATE, id });
    return { kind: 'done', status: 'applied', id, requestId: request.id };
  });
}

/** Any iam.group.map holder may turn a request down, the requester included (withdraw). */
export function rejectMapping(pool: Pool, caller: Caller, requestId: string) {
  return transaction(pool, async (tx): Promise<MappingOutcome> => {
    await lock(tx, caller);
    const request = await findRequest(tx, caller.access.tenantId, requestId);
    if (!request) return refused(404, 'REQUEST_NOT_FOUND');
    await decide(tx, caller, { request, status: 'rejected' });
    const entity = { type: MAPPING_AGGREGATE, id: null } as const;
    const changes = { request_id: request.id, status: 'rejected' };
    await auditIam(tx, caller, { action: 'iam.group.reject', entity, changes });
    return { kind: 'done', status: 'rejected', id: null, requestId: request.id };
  });
}
