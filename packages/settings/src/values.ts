// Versioned setting values in conf.value. Lifecycle: draft | testing → pending_approval (critical)
// → active. A failed test or a replaced proposal never touches the active version; rollback
// stores the old value as a new version.
import type { PoolClient } from 'pg';
import type { SettingDefinition } from './catalog.ts';

type Database = Pick<PoolClient, 'query'>;
export type Environment = 'dev' | 'stage' | 'prod';
export type ValueStatus =
  'draft' | 'testing' | 'pending_approval' | 'active' | 'superseded' | 'failed' | 'rolled_back';

/** One setting slot: global keys have no tenant. */
export interface SettingRef {
  key: string;
  tenant: string | null;
  environment: Environment;
}

export interface Version {
  id: string;
  version: number;
  status: ValueStatus;
  value: unknown;
  actor_id: string;
}

const COLUMNS = 'id, version, status, value, actor_id';
const MATCH =
  'key = $1 AND tenant_id IS NOT DISTINCT FROM $2 AND scope_id IS NULL AND environment = $3';

export function settingRef(
  definition: SettingDefinition,
  tenantId: string,
  environment: Environment,
): SettingRef {
  return {
    key: definition.key,
    tenant: definition.scope === 'global' ? null : tenantId,
    environment,
  };
}

function refValues(ref: SettingRef): unknown[] {
  return [ref.key, ref.tenant, ref.environment];
}

async function lock(tx: Database, ref: SettingRef): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    JSON.stringify(['conf.value', ...refValues(ref)]),
  ]);
}

/** Stores the next version; earlier proposals still testing or awaiting approval are superseded. */
export async function insertVersion(
  tx: Database,
  ref: SettingRef,
  input: { value: unknown; actorId: string; status: 'draft' | 'testing' },
): Promise<Version> {
  await lock(tx, ref);
  await tx.query(
    `UPDATE conf.value SET status = 'superseded'
      WHERE ${MATCH} AND status IN ('draft', 'testing', 'pending_approval')`,
    refValues(ref),
  );
  const { rows } = await tx.query<Version>(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id)
     SELECT $1, $2, $3, $4::jsonb, coalesce(max(version), 0) + 1, $5, $6
       FROM conf.value WHERE ${MATCH}
     RETURNING ${COLUMNS}`,
    [...refValues(ref), JSON.stringify(input.value), input.status, input.actorId],
  );
  return rows[0] as Version;
}

/** Compare-and-set on status: false when a newer proposal replaced the version meanwhile. */
export async function moveVersion(
  tx: Database,
  id: string,
  change: { from: ValueStatus; to: 'failed' | 'pending_approval' },
): Promise<boolean> {
  const result = await tx.query('UPDATE conf.value SET status = $3 WHERE id = $1 AND status = $2', [
    id,
    change.from,
    change.to,
  ]);
  return result.rowCount === 1;
}

/** Makes the version active; the previous active one becomes `replaced`. Null when stale. */
export async function activateVersion(
  tx: Database,
  ref: SettingRef,
  id: string,
  options: { from: ValueStatus; approvedBy?: string; replaced: 'superseded' | 'rolled_back' },
): Promise<Version | null> {
  await lock(tx, ref);
  const candidate = await tx.query('SELECT 1 FROM conf.value WHERE id = $1 AND status = $2', [
    id,
    options.from,
  ]);
  if (!candidate.rowCount) return null;
  await tx.query(`UPDATE conf.value SET status = $4 WHERE ${MATCH} AND status = 'active'`, [
    ...refValues(ref),
    options.replaced,
  ]);
  const { rows } = await tx.query<Version>(
    `UPDATE conf.value SET status = 'active', activated_at = now(), approved_by = $2
      WHERE id = $1 RETURNING ${COLUMNS}`,
    [id, options.approvedBy ?? null],
  );
  return rows[0] ?? null;
}

export async function findVersion(
  db: Database,
  ref: SettingRef,
  query: { version: number; status?: ValueStatus; wasActive?: boolean },
): Promise<Version | undefined> {
  const { rows } = await db.query<Version>(
    `SELECT ${COLUMNS} FROM conf.value WHERE ${MATCH} AND version = $4
        AND ($5::text IS NULL OR status = $5) AND (NOT $6 OR activated_at IS NOT NULL)`,
    [...refValues(ref), query.version, query.status ?? null, query.wasActive ?? false],
  );
  return rows[0];
}

export async function activeVersion(db: Database, ref: SettingRef): Promise<Version | undefined> {
  const { rows } = await db.query<Version>(
    `SELECT ${COLUMNS} FROM conf.value WHERE ${MATCH} AND status = 'active'`,
    refValues(ref),
  );
  return rows[0];
}

/** Active values of the given keys for one tenant (global keys included). */
export async function activeValues(
  db: Database,
  tenantId: string,
  environment: Environment,
  keys: string[],
): Promise<Map<string, Version>> {
  const { rows } = await db.query<Version & { key: string }>(
    `SELECT key, ${COLUMNS} FROM conf.value
      WHERE key = ANY($1) AND (tenant_id = $2 OR tenant_id IS NULL) AND scope_id IS NULL
        AND environment = $3 AND status = 'active'`,
    [keys, tenantId, environment],
  );
  return new Map(rows.map(({ key, ...version }) => [key, version]));
}

export interface HistoryEntry extends Version {
  approved_by: string | null;
  created_at: Date;
  activated_at: Date | null;
}

/** Every stored version of one setting slot, newest first. */
export async function versionHistory(
  db: Database,
  ref: SettingRef,
  limit: number,
): Promise<HistoryEntry[]> {
  const { rows } = await db.query<HistoryEntry>(
    `SELECT ${COLUMNS}, approved_by, created_at, activated_at FROM conf.value
      WHERE ${MATCH} ORDER BY version DESC LIMIT $4`,
    [...refValues(ref), limit],
  );
  return rows;
}
