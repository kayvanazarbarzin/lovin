import { scopeFilter, type Access } from '@lavin/authz';
import type { Pool } from 'pg';
import { redactChanges } from './redact.ts';
import type { AuditEntry, AuditPage, AuditQuery } from './schema.ts';

type Database = Pick<Pool, 'query'>;
export const READ_AUDIT = 'admin.audit.read';

/** Pass the caller's open transaction for mutations. A standalone denial is one atomic INSERT. */
export async function writeAudit(tx: Database, entry: AuditEntry): Promise<void> {
  await tx.query(
    `INSERT INTO logs.audit_event (tenant_id, actor_type, actor_id, action, entity_type,
       entity_id, outcome, changes, correlation_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      entry.tenant_id,
      entry.actor_type,
      entry.actor_id,
      entry.action,
      entry.entity_type,
      entry.entity_id,
      entry.outcome,
      entry.changes && redactChanges(entry.changes),
      entry.correlation_id,
    ],
  );
}

export async function listAudit(
  db: Database,
  access: Access,
  query: AuditQuery,
): Promise<AuditPage> {
  const scope = scopeFilter(access, READ_AUDIT, { columns: { tenant: 'tenant_id' } });
  const clauses = [scope.text];
  const values = [...scope.values];
  const filters = {
    entity_type: 'entity_type =',
    entity_id: 'entity_id =',
    actor_id: 'actor_id =',
    correlation_id: 'correlation_id =',
    from: 'occurred_at >=',
    to: 'occurred_at <=',
    cursor: 'seq <',
  } as const;
  for (const key of Object.keys(filters) as (keyof typeof filters)[]) {
    if (query[key] !== undefined) clauses.push(`${filters[key]} $${values.push(query[key])}`);
  }
  const limit = values.push(query.limit + 1);
  const { rows } = await db.query<
    Omit<AuditPage['items'][number], 'occurred_at'> & { seq: string; occurred_at: Date }
  >(
    `SELECT seq, id, tenant_id, occurred_at, actor_type, actor_id, action, entity_type, entity_id,
            outcome, changes, correlation_id FROM logs.audit_event
      WHERE ${clauses.join(' AND ')} ORDER BY seq DESC LIMIT $${limit}`,
    values,
  );
  const page = rows.slice(0, query.limit);
  return {
    items: page.map(({ seq: _seq, occurred_at, ...row }) => ({
      ...row,
      occurred_at: occurred_at.toISOString(),
    })),
    next_cursor: rows.length > query.limit ? (page.at(-1)?.seq ?? null) : null,
  };
}

export function createAuditStore(db: Database) {
  return {
    write: (entry: AuditEntry) => writeAudit(db, entry),
    list: (access: Access, query: AuditQuery) => listAudit(db, access, query),
  };
}
export type AuditStore = ReturnType<typeof createAuditStore>;

/** One consistent database snapshot covers all tenants, including a changed payload or a broken link. */
export async function verifyAudit(db: Database) {
  const { rows } = await db.query<{ tenant_id: string; seq: string }>(
    `SELECT tenant_id, seq FROM (
       SELECT tenant_id, seq, prev_hash, lag(hash) OVER (PARTITION BY tenant_id ORDER BY seq) AS expected_previous,
              hash = logs.audit_hash(e) AS matches FROM logs.audit_event e
     ) chain WHERE NOT matches OR prev_hash IS DISTINCT FROM expected_previous
     ORDER BY tenant_id, seq LIMIT 1`,
  );
  return rows[0] ?? null;
}
