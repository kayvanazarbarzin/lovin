// Writing a full ERP read into `sale.erp_record` (T-509): a record is written only when its fields
// differ or it was marked deleted (a repeated read changes nothing), and a record the read no
// longer returns is marked deleted, never removed. Runs in the caller's transaction, after the
// whole read succeeded, so a failed read leaves the previous data as it was.
import type { ErpSnapshot } from '@lavin/erp';
import { ERP_ENTITIES, type ErpEntity } from '@lavin/settings';
import type { ClientBase } from 'pg';

export type ErpChanges = Partial<Record<ErpEntity, { changed: number; deleted: number }>>;

async function upsert(
  tx: ClientBase,
  input: { tenantId: string; entity: ErpEntity; snapshot: ErpSnapshot; now: Date },
) {
  const rows = input.snapshot[input.entity] ?? [];
  const result = await tx.query(
    `INSERT INTO sale.erp_record AS r (tenant_id, entity, external_id, fields, synced_at)
     SELECT $1, $2, item.id, item.fields::jsonb, $5
       FROM unnest($3::text[], $4::text[]) AS item(id, fields)
     ON CONFLICT (tenant_id, entity, external_id) DO UPDATE
       SET fields = EXCLUDED.fields, synced_at = EXCLUDED.synced_at, deleted = false
     WHERE r.fields IS DISTINCT FROM EXCLUDED.fields OR r.deleted`,
    [
      input.tenantId,
      input.entity,
      rows.map((row) => row.id),
      rows.map((row) => JSON.stringify(row.fields)),
      input.now,
    ],
  );
  const gone = await tx.query(
    `UPDATE sale.erp_record SET deleted = true, synced_at = $4
      WHERE tenant_id = $1 AND entity = $2 AND NOT deleted AND NOT (external_id = ANY($3::text[]))`,
    [input.tenantId, input.entity, rows.map((row) => row.id), input.now],
  );
  return { changed: result.rowCount ?? 0, deleted: gone.rowCount ?? 0 };
}

/** Saves every entity the read returned; returns what changed per entity. */
export async function saveErpRecords(
  tx: ClientBase,
  input: { tenantId: string; snapshot: ErpSnapshot; now: Date },
): Promise<ErpChanges> {
  const changes: ErpChanges = {};
  for (const entity of ERP_ENTITIES)
    if (input.snapshot[entity]) changes[entity] = await upsert(tx, { ...input, entity });
  return changes;
}
