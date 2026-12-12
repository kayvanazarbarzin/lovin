// Customer groups for other modules' rules (T-538): the current groups of the account a projected
// deal, contact or lead belongs to (the decision input `customerGroups`), and which group keys a
// rule names that no live group has (refused when the rule is published).
import type { ClientBase, Pool } from 'pg';

type Database = Pool | ClientBase;

/** Group keys of the account the record (`entity`, Corteza record id) names in `account_id`. */
export async function recordGroups(
  db: Database,
  tenantId: string,
  record: { entity: 'deal' | 'contact' | 'lead'; recordId: string },
) {
  const { rows } = await db.query<{ key: string }>(
    `SELECT DISTINCT g.key FROM sale.crm_record r
       JOIN sale.customer_group_member m
         ON m.tenant_id = r.tenant_id AND m.member AND m.account_id::text = r.fields->>'account_id'
       JOIN sale.customer_group g ON g.id = m.group_id AND g.deleted_at IS NULL
      WHERE r.tenant_id = $1 AND r.entity = $2 AND r.record_id = $3
      ORDER BY g.key`,
    [tenantId, record.entity, record.recordId],
  );
  return rows.map((row) => row.key);
}

/** The keys among `keys` that no live group of the tenant has, in the given order. */
export async function missingGroups(db: Database, tenantId: string, keys: readonly string[]) {
  if (!keys.length) return [];
  const { rows } = await db.query<{ key: string }>(
    `SELECT key FROM sale.customer_group
      WHERE tenant_id = $1 AND key = ANY ($2::text[]) AND deleted_at IS NULL`,
    [tenantId, keys],
  );
  const live = new Set(rows.map((row) => row.key));
  return keys.filter((key) => !live.has(key));
}
