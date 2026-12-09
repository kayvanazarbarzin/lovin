// Read projection of Corteza records into `sale` (ADR-001 §4, ADR-006). Corteza 2024.9 workflow
// triggers could not be bound to a start step through the API (docs/poc/corteza.md), so changes are
// pulled: every interval, records created/updated/deleted since a stored cursor are upserted. The
// cursor lives in the database, so a restart resumes where it stopped (no loss); the upsert keeps
// the highest revision, so re-reading the cursor's second is harmless. Each page is one
// transaction that also writes `crm.<entity>.changed.v1` for every row that really changed.
import { randomUUID } from 'node:crypto';
import { createEvent, writeOutboxBatch } from '@lavin/events';
import type { Pool } from 'pg';
import type { CortezaClient } from './corteza.ts';
import { recordAggregateId } from './ids.ts';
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

const UPSERT = `
  INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, team_id, owner_user_id, fields, created_at, changed_at, deleted)
  SELECT $1, $2, r.record_id, r.revision, r.team_id, r.owner_user_id, r.fields, r.created_at, r.changed_at, r.deleted
    FROM jsonb_to_recordset($3::jsonb) AS r(record_id text, revision integer, team_id uuid,
      owner_user_id uuid, fields jsonb, created_at timestamptz, changed_at timestamptz, deleted boolean)
  ON CONFLICT (tenant_id, entity, record_id) DO UPDATE SET revision = excluded.revision,
    team_id = excluded.team_id, owner_user_id = excluded.owner_user_id, fields = excluded.fields,
    created_at = excluded.created_at, changed_at = excluded.changed_at, deleted = excluded.deleted,
    projected_at = now()
  WHERE sale.crm_record.revision < excluded.revision OR (excluded.deleted AND NOT sale.crm_record.deleted)
  RETURNING record_id, revision, team_id, owner_user_id, deleted, (xmax = 0) AS created`;

interface Changed {
  record_id: string;
  revision: number;
  team_id: string | null;
  owner_user_id: string | null;
  deleted: boolean;
  created: boolean;
}

function changeEvent(tenantId: string, entity: CrmEntity, row: Changed) {
  return createEvent({
    tenant_id: tenantId,
    event_type: `crm.${entity}.changed.v1`,
    schema_version: 1,
    aggregate_type: `crm_${entity}`,
    aggregate_id: recordAggregateId(tenantId, entity, row.record_id),
    aggregate_version: row.revision,
    correlation_id: randomUUID(),
    actor: { type: 'service', id: 'crm-projector' },
    payload: {
      record_id: row.record_id,
      revision: row.revision,
      change: row.deleted ? 'deleted' : row.created ? 'created' : 'updated',
      team_id: row.team_id,
      owner_user_id: row.owner_user_id,
    },
  });
}

/** One page in one transaction: multi-row upsert, then one event per row that really changed. */
async function applyPage(target: ProjectionTarget, entity: CrmEntity, records: CrmRecord[]) {
  const latest = new Map<string, CrmRecord>();
  for (const record of records) {
    const seen = latest.get(record.id);
    if (record.tenantId === target.tenantId && (!seen || seen.revision < record.revision))
      latest.set(record.id, record);
  }
  if (!latest.size) return;
  const rows = [...latest.values()].map((record) => ({
    record_id: record.id,
    revision: record.revision,
    team_id: uuidOrNull(record.teamId),
    owner_user_id: uuidOrNull(record.ownerUserId),
    fields: record.fields,
    created_at: record.createdAt,
    changed_at: record.deletedAt ?? record.updatedAt ?? record.createdAt,
    deleted: record.deletedAt !== null,
  }));
  const tx = await target.pool.connect();
  try {
    await tx.query('BEGIN');
    const changed = await tx.query<Changed>(UPSERT, [
      target.tenantId,
      entity,
      JSON.stringify(rows),
    ]);
    await writeOutboxBatch(
      tx,
      changed.rows.map((row) => changeEvent(target.tenantId, entity, row)),
    );
    await tx.query('COMMIT');
  } catch (error) {
    await tx.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    tx.release();
  }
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
    const records = page.set.map((raw) => fromCorteza(module, raw));
    await applyPage(target, entity, records);
    latest = records.reduce(newest, latest);
    seen += records.length;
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
