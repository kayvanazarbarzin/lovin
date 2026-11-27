// Read projection of Corteza records into `sale` (ADR-001 §4, ADR-006). Corteza 2024.9 workflow
// triggers could not be bound to a start step through the API (docs/poc/corteza.md), so changes are
// pulled: every interval, records created/updated/deleted since a stored cursor are upserted. The
// cursor lives in the database, so a restart resumes where it stopped (no loss); the upsert keeps
// the highest revision, so re-reading the cursor's second is harmless.
import type { Pool } from 'pg';
import type { CortezaClient } from './corteza.ts';
import { fromCorteza, type CrmRecord } from './mapping.ts';
import type { CrmEntity, CrmRepository } from './repository.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidOrNull = (value: string | null) => (value && UUID.test(value) ? value : null);
const EPOCH = new Date(0);

export interface ProjectionTarget {
  client: CortezaClient;
  crm: CrmRepository;
  pool: Pool;
  /** The installation's tenant; records of other tenants in the namespace are skipped. */
  tenantId: string;
}

async function upsert(target: ProjectionTarget, entity: CrmEntity, record: CrmRecord) {
  if (record.tenantId !== target.tenantId) return;
  await target.pool.query(
    `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, team_id, owner_user_id, fields, changed_at, deleted)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (tenant_id, entity, record_id) DO UPDATE SET revision = excluded.revision,
       team_id = excluded.team_id, owner_user_id = excluded.owner_user_id, fields = excluded.fields,
       changed_at = excluded.changed_at, deleted = excluded.deleted, projected_at = now()
     WHERE sale.crm_record.revision < excluded.revision OR (excluded.deleted AND NOT sale.crm_record.deleted)`,
    [
      record.tenantId,
      entity,
      record.id,
      record.revision,
      uuidOrNull(record.teamId),
      uuidOrNull(record.ownerUserId),
      JSON.stringify(record.fields),
      record.deletedAt ?? record.updatedAt ?? record.createdAt,
      record.deletedAt !== null,
    ],
  );
}

const newest = (latest: string, record: CrmRecord) =>
  [record.createdAt, record.updatedAt, record.deletedAt].reduce<string>(
    (max, at) => (at && at > max ? at : max),
    latest,
  );

async function readCursor(target: ProjectionTarget, entity: CrmEntity) {
  const { rows } = await target.pool.query<{ cursor: Date }>(
    'SELECT cursor FROM sale.crm_cursor WHERE tenant_id = $1 AND name = $2',
    [target.tenantId, entity],
  );
  return rows[0]?.cursor ?? EPOCH;
}

/**
 * One pass for one entity; returns the number of records seen. `fullScan` re-reads every record
 * (reconciliation); the cursor never moves backwards.
 */
export async function syncEntity(target: ProjectionTarget, entity: CrmEntity, fullScan = false) {
  const { ns, module } = await target.crm.meta(entity);
  const from = fullScan ? EPOCH : await readCursor(target, entity);
  const since = from.toISOString().replace(/\.\d+Z$/, 'Z');
  const query = `createdAt >= '${since}' OR updatedAt >= '${since}' OR deletedAt >= '${since}'`;
  let latest = since;
  let seen = 0;
  let pageCursor: string | undefined;
  do {
    const params: Record<string, string> = { query, deleted: '1', limit: '500', sort: 'createdAt' };
    if (pageCursor) params['pageCursor'] = pageCursor;
    const page = await target.client.search(ns, module.moduleID, params);
    for (const raw of page.set) {
      const record = fromCorteza(module, raw);
      await upsert(target, entity, record);
      latest = newest(latest, record);
      seen++;
    }
    pageCursor = page.filter.nextPage;
  } while (pageCursor);
  await target.pool.query(
    `INSERT INTO sale.crm_cursor (tenant_id, name, cursor) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, name) DO UPDATE SET cursor = greatest(sale.crm_cursor.cursor, excluded.cursor)`,
    [target.tenantId, entity, latest],
  );
  return seen;
}

export function startProjector(
  input: ProjectionTarget & {
    entities: CrmEntity[];
    intervalMs?: number;
    onError?: (error: unknown) => void;
  },
) {
  let stopped = false;
  const loop = (async () => {
    while (!stopped) {
      for (const entity of input.entities) {
        await syncEntity(input, entity).catch((error: unknown) => input.onError?.(error));
      }
      await new Promise((resolve) => setTimeout(resolve, input.intervalMs ?? 500));
    }
  })();
  return {
    async stop() {
      stopped = true;
      await loop;
    },
  };
}
