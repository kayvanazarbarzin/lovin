// Security sweep (T-417): inserts one seed row per call, scoped to the victim tenant.
import type pg from 'pg';

export type Ids = Record<string, string>;
type Values = Record<string, unknown>;
export type Add = ReturnType<typeof inserter>;

// Child rows that take their tenant from the parent row.
const WITHOUT_TENANT = new Set(['task.board_column', 'task.dependency']);

/** Inserts one row for the tenant and returns its `id` (or the given `key` column). */
export function inserter(db: pg.Pool, tenant: string) {
  return async (table: string, values: Values, key = 'id'): Promise<string> => {
    const row = WITHOUT_TENANT.has(table) ? values : { tenant_id: tenant, ...values };
    const columns = Object.keys(row);
    const placeholders = columns.map((_, index) => `$${index + 1}`).join(', ');
    const { rows } = await db.query<Record<string, string>>(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders}) RETURNING ${key}`,
      Object.values(row),
    );
    const id = rows[0]?.[key];
    if (!id) throw new Error(`${table}: no ${key}`);
    return String(id);
  };
}

export interface Victim {
  tenant: string;
  unit: string;
  team: string;
  owner: string;
  member: string;
}
