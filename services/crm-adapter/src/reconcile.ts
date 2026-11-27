// Reconciliation of the `sale` projection (ADR-006 §4): per entity, Corteza's count of the tenant's
// live records is compared with the projection's. On a mismatch the entity is re-read in full;
// the revision-guarded upsert inserts what is missing and leaves current rows alone, so one run
// repairs a gap (e.g. rows lost in a restore). The cursor is not moved backwards.
import { syncEntity, type ProjectionTarget } from './projector.ts';
import type { CrmEntity } from './repository.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Reconciliation {
  entity: CrmEntity;
  corteza: number;
  projected: number;
  /** True when the counts differed and the entity was re-read. */
  resynced: boolean;
}

async function cortezaCount(target: ProjectionTarget, entity: CrmEntity) {
  if (!UUID.test(target.tenantId)) throw new Error('tenant id is not a UUID');
  const { ns, module } = await target.crm.meta(entity);
  const page = await target.client.search(ns, module.moduleID, {
    query: `tenant_id = '${target.tenantId}'`,
    deleted: '0',
    limit: '1',
    incTotal: 'true',
  });
  if (page.filter.total === undefined) throw new Error('Corteza returned no total');
  return page.filter.total;
}

async function projectedCount(target: ProjectionTarget, entity: CrmEntity) {
  const { rows } = await target.pool.query<{ n: string }>(
    'SELECT count(*) AS n FROM sale.crm_record WHERE tenant_id = $1 AND entity = $2 AND NOT deleted',
    [target.tenantId, entity],
  );
  return Number(rows[0]?.n ?? 0);
}

export async function reconcileEntity(
  target: ProjectionTarget,
  entity: CrmEntity,
): Promise<Reconciliation> {
  const corteza = await cortezaCount(target, entity);
  const projected = await projectedCount(target, entity);
  if (corteza === projected) return { entity, corteza, projected, resynced: false };
  await syncEntity(target, entity, true);
  return { entity, corteza, projected, resynced: true };
}
