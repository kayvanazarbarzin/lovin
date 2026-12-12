import { createEvent, writeOutbox } from '@lavin/events';
import type { FlowableClient } from '@lavin/workflow-facade';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import {
  audit,
  conflict,
  DefinitionError,
  lockedDefinition,
  unknownGroups,
  type Caller,
  type Target,
} from './lifecycle.ts';
import * as repo from './repo.ts';
import type { Definition } from './schema.ts';

export function submit(pool: Pool, caller: Caller, target: Target & { requestKey?: string }) {
  return transaction(pool, async (tx) => {
    const row = await lockedDefinition(tx, caller, target);
    const tenant = caller.access.tenantId;
    if (target.requestKey) {
      const prior = await repo.findRequest(tx, tenant, caller.userId, target.requestKey);
      if (prior?.id === row.id) return row;
      if (prior) throw new DefinitionError(409, 'IDEMPOTENCY_KEY_REUSED');
    }
    if (row.status === 'pending_approval' && row.requested_by === caller.userId) return row;
    if (row.status !== 'validated' || !row.simulated_at || !row.executable_xml) conflict();
    if (await repo.versionWithStatus(tx, tenant, row.key, 'pending_approval')) conflict();
    const active = await repo.versionWithStatus(tx, tenant, row.key, 'deployed');
    if (active && active.version >= row.version) conflict();
    const version = await repo.requestDeployment(tx, tenant, {
      id: row.id,
      actor: caller.userId,
      ...(target.requestKey ? { key: target.requestKey } : {}),
    });
    await audit(tx, caller, version, { name: 'request_deployment' });
    return version;
  });
}

export function rollback(pool: Pool, caller: Caller, target: Target) {
  return transaction(pool, async (tx) => {
    const row = await lockedDefinition(tx, caller, target);
    const tenant = caller.access.tenantId;
    if (row.status !== 'retired' || !row.executable_xml || !row.simulated_at) conflict();
    const pending = await repo.versionWithStatus(tx, tenant, row.key, 'pending_approval');
    if (pending?.rollback_of === row.id && pending.requested_by === caller.userId) return pending;
    const active = await repo.versionWithStatus(tx, tenant, row.key, 'deployed');
    if (pending || !active || active.rollback_of === row.id) conflict();
    const draft = await repo.insertDefinition(tx, tenant, row);
    const version = await repo.requestDeployment(tx, tenant, {
      id: draft.id,
      actor: caller.userId,
      rollback: row,
    });
    await audit(tx, caller, version, { name: 'request_rollback' });
    return version;
  });
}

type Engine = Pick<FlowableClient, 'deployVersion'>;

function recordApproval(pool: Pool, caller: Caller, target: Target) {
  return transaction(pool, async (tx) => {
    const row = await lockedDefinition(tx, caller, target);
    if (row.requested_by === caller.userId)
      throw new DefinitionError(403, 'SECOND_APPROVER_REQUIRED');
    if (row.status === 'deployed') return;
    if (row.status !== 'pending_approval' || !row.executable_xml) conflict();
    if (row.approved_by) return;
    await repo.saveApprover(tx, caller.access.tenantId, row.id, caller.userId);
    await audit(tx, caller, row, { name: 'approve' });
  });
}

async function deployed(
  tx: PoolClient,
  caller: Caller,
  row: Definition,
  rollbackOf: string | null,
) {
  const tenant = caller.access.tenantId;
  await audit(tx, caller, row, { name: rollbackOf ? 'rollback' : 'deploy' });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: tenant,
      event_type: 'workflow.definition.deployed.v1',
      schema_version: 1,
      aggregate_type: 'workflow_definition',
      aggregate_id: row.id,
      aggregate_version: row.version,
      correlation_id: caller.correlationId,
      actor: { type: 'user', id: caller.userId },
      payload: { key: row.key, kind: row.kind, version: row.version, rollback_of: rollbackOf },
    }),
  );
}

export async function approve(
  { pool, engine }: { pool: Pool; engine: Engine | null },
  caller: Caller,
  target: Target,
) {
  if (!engine) throw new DefinitionError(503, 'WORKFLOW_ENGINE_UNAVAILABLE');
  await recordApproval(pool, caller, target);
  return transaction(pool, async (tx) => {
    const row = await lockedDefinition(tx, caller, target);
    if (row.status === 'deployed') return row;
    if (row.status !== 'pending_approval' || !row.approved_by || !row.executable_xml)
      return conflict();
    const tenantId = caller.access.tenantId;
    if ((await unknownGroups(tx, tenantId, row.kind, row.executable_xml)).length) {
      await audit(tx, caller, row, { name: 'deploy', outcome: 'error' });
      return new DefinitionError(422, 'UNKNOWN_GROUP');
    }
    const deployment = await engine
      .deployVersion({ tenantId, id: row.id, xml: row.executable_xml, kind: row.kind })
      .catch(() => null);
    if (!deployment) {
      await audit(tx, caller, row, { name: 'deploy', outcome: 'error' });
      return new DefinitionError(503, 'WORKFLOW_ENGINE_UNAVAILABLE');
    }
    const version = await repo.activateDeployment(tx, tenantId, row, deployment.id);
    await deployed(tx, caller, version, row.rollback_of);
    return version;
  });
}
