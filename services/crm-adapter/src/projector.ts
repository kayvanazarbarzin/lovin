// Read projection of Corteza records into Lavin's Postgres (ADR-001 §4). Corteza 2024.9 workflow
// triggers could not be bound to a start step through the API (docs/poc/corteza.md), so changes are
// pulled: every interval, records created/updated/deleted since a stored cursor are upserted. The
// cursor lives in the database, so a restart resumes where it stopped (no loss); the upsert keeps
// the highest revision, so re-reading the cursor's second is harmless.
import type { Pool } from 'pg';
import type { CortezaClient } from './corteza.ts';
import { fromCorteza, type CrmRecord } from './mapping.ts';
import type { CrmEntity, CrmRepository } from './repository.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function upsert(pool: Pool, entity: CrmEntity, record: CrmRecord) {
  if (!UUID.test(record.tenantId)) return;
  await pool.query(
    `INSERT INTO sale.crm_record (tenant_id, entity, record_id, revision, team_id, owner_user_id, fields, changed_at, deleted)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (entity, record_id) DO UPDATE SET revision = excluded.revision, team_id = excluded.team_id,
       owner_user_id = excluded.owner_user_id, fields = excluded.fields, changed_at = excluded.changed_at,
       deleted = excluded.deleted
     WHERE sale.crm_record.revision < excluded.revision OR (excluded.deleted AND NOT sale.crm_record.deleted)`,
    [
      record.tenantId,
      entity,
      record.id,
      record.revision,
      record.teamId,
      record.ownerUserId,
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

/** One pass for one entity; returns the number of records seen. */
export async function syncEntity(
  client: CortezaClient,
  crm: CrmRepository,
  pool: Pool,
  entity: CrmEntity,
) {
  const { ns, module } = await crm.meta(entity);
  const cursorRow = await pool.query<{ cursor: Date }>(
    'SELECT cursor FROM sale.crm_cursor WHERE name = $1',
    [entity],
  );
  const since = (cursorRow.rows[0]?.cursor ?? new Date(0)).toISOString().replace(/\.\d+Z$/, 'Z');
  const query = `createdAt >= '${since}' OR updatedAt >= '${since}' OR deletedAt >= '${since}'`;
  let latest = since;
  let seen = 0;
  let pageCursor: string | undefined;
  do {
    const params: Record<string, string> = { query, deleted: '1', limit: '500', sort: 'createdAt' };
    if (pageCursor) params['pageCursor'] = pageCursor;
    const page = await client.search(ns, module.moduleID, params);
    for (const raw of page.set) {
      const record = fromCorteza(module, raw);
      await upsert(pool, entity, record);
      latest = newest(latest, record);
      seen++;
    }
    pageCursor = page.filter.nextPage;
  } while (pageCursor);
  await pool.query(
    `INSERT INTO sale.crm_cursor (name, cursor) VALUES ($1, $2)
     ON CONFLICT (name) DO UPDATE SET cursor = greatest(sale.crm_cursor.cursor, excluded.cursor)`,
    [entity, latest],
  );
  return seen;
}

export function startProjector(input: {
  client: CortezaClient;
  crm: CrmRepository;
  pool: Pool;
  entities: CrmEntity[];
  intervalMs?: number;
  onError?: (error: unknown) => void;
}) {
  let stopped = false;
  const loop = (async () => {
    while (!stopped) {
      for (const entity of input.entities) {
        await syncEntity(input.client, input.crm, input.pool, entity).catch((error: unknown) =>
          input.onError?.(error),
        );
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
