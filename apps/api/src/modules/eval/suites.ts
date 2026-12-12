// Golden sets (ADR-009 §1, PRD EVL-001, T-402): a suite in a business unit, owned by its creator;
// each edit or import adds the next immutable version with its own cases. Reachable when the
// suite's business unit or owner is in the caller's scope; otherwise "not found".
import { scopeFilter, type Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import type { GoldenCase } from './cases.ts';
import { recordSuiteChange, type Actor } from './changes.ts';

export const VIEW = 'eval.suite.view';
export const EDIT = 'eval.suite.edit';

export interface SuiteRow {
  id: string;
  key: string;
  name: string;
  business_unit_id: string;
  owner_id: string;
  current_version: number;
  case_count: number | null;
  version: string;
  created_at: Date;
  updated_at: Date;
}

export interface VersionRow {
  id: string;
  number: number;
  source: 'manual' | 'json' | 'csv' | 'production';
  note: string;
  case_count: number;
  created_by: string;
  created_at: Date;
}

const COLUMNS = `s.id, s.key, s.name, s.business_unit_id, s.owner_id, s.current_version, s.version,
  s.created_at, s.updated_at,
  (SELECT v.case_count FROM eval.suite_version v
    WHERE v.suite_id = s.id AND v.number = s.current_version) AS case_count`;

const suiteScope = (access: Access, permission: string, firstParameter: number) =>
  scopeFilter(access, permission, {
    columns: { tenant: 's.tenant_id', businessUnit: 's.business_unit_id', owner: 's.owner_id' },
    firstParameter,
  });

export async function listSuites(db: Queryable, access: Access) {
  const scope = suiteScope(access, VIEW, 1);
  const { rows } = await db.query<SuiteRow>(
    `SELECT ${COLUMNS} FROM eval.suite s WHERE ${scope.text} ORDER BY s.key LIMIT 500`,
    scope.values,
  );
  return rows;
}

export async function findSuite(
  db: Queryable,
  access: Access,
  input: { id: string; permission: string; lock?: boolean },
) {
  const scope = suiteScope(access, input.permission, 2);
  const { rows } = await db.query<SuiteRow>(
    `SELECT ${COLUMNS} FROM eval.suite s WHERE s.id = $1 AND ${scope.text}
      ${input.lock ? 'FOR UPDATE OF s' : ''}`,
    [input.id, ...scope.values],
  );
  return rows[0];
}

/** 'unknown' = no such unit in the tenant; 'denied' = a suite there would be outside the edit scope. */
export async function unitForCreate(
  db: Queryable,
  access: Access,
  input: { unitId: string; ownerId: string },
) {
  const unit = await db.query('SELECT 1 FROM orgs.business_unit WHERE id = $1 AND tenant_id = $2', [
    input.unitId,
    access.tenantId,
  ]);
  if (unit.rows.length === 0) return 'unknown' as const;
  const scope = scopeFilter(access, EDIT, {
    columns: { tenant: 's.tenant_id', businessUnit: 's.business_unit_id', owner: 's.owner_id' },
    firstParameter: 4,
  });
  const { rows } = await db.query<{ allowed: boolean }>(
    `SELECT ${scope.text} AS allowed
       FROM (VALUES ($1::uuid, $2::uuid, $3::uuid)) AS s(tenant_id, business_unit_id, owner_id)`,
    [access.tenantId, input.unitId, input.ownerId, ...scope.values],
  );
  return rows[0]?.allowed === true ? ('allowed' as const) : ('denied' as const);
}

/** Business units where the caller may create a suite (as its owner), for the UI's unit choice. */
export async function unitsForCreate(db: Queryable, access: Access, ownerId: string) {
  const scope = suiteScope(access, EDIT, 3);
  const { rows } = await db.query<{ id: string; name: string }>(
    `SELECT s.business_unit_id AS id, s.name
       FROM (SELECT u.tenant_id, u.id AS business_unit_id, $2::uuid AS owner_id, u.name
               FROM orgs.business_unit u WHERE u.tenant_id = $1) AS s
      WHERE ${scope.text}
      ORDER BY s.name LIMIT 500`,
    [access.tenantId, ownerId, ...scope.values],
  );
  return rows;
}

/** A new suite without cases (version 0), or 'key_taken'. */
export async function createSuite(
  tx: ClientBase,
  actor: Actor,
  input: { key: string; name: string; businessUnitId: string },
) {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO eval.suite (tenant_id, key, name, business_unit_id, owner_id)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT (tenant_id, key) DO NOTHING RETURNING id`,
    [actor.access.tenantId, input.key, input.name, input.businessUnitId, actor.actorId],
  );
  const id = rows[0]?.id;
  if (!id) return 'key_taken' as const;
  const suite = await findSuite(tx, actor.access, { id, permission: EDIT });
  if (!suite) throw new Error('suite not readable after insert');
  await recordSuiteChange(tx, actor, { suite, change: 'created' });
  return suite;
}

const INSERT_CASES = `INSERT INTO eval.test_case (tenant_id, suite_version_id, ordinal, key, category,
    turns, expected, failure_signals, must_include, must_not_include, weight, expected_sources)
  SELECT $1, $2, c.ordinal, c.key, c.category, c.turns, c.expected, c.failure_signals,
         c.must_include, c.must_not_include, c.weight, c.expected_sources
    FROM jsonb_to_recordset($3::jsonb) AS c(ordinal int, key text, category text, turns jsonb,
         expected text, failure_signals text[], must_include text[], must_not_include text[],
         weight numeric, expected_sources uuid[])`;

/** Adds the next version to a suite read `FOR UPDATE`; returns the suite as it is now. */
export async function addVersion(
  tx: ClientBase,
  actor: Actor,
  input: { suite: SuiteRow; source: VersionRow['source']; note: string; cases: GoldenCase[] },
) {
  const number = input.suite.current_version + 1;
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO eval.suite_version (tenant_id, suite_id, number, source, note, case_count,
       created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [
      actor.access.tenantId,
      input.suite.id,
      number,
      input.source,
      input.note,
      input.cases.length,
      actor.actorId,
    ],
  );
  const versionId = rows[0]?.id;
  const cases = input.cases.map((item, index) => ({ ...item, ordinal: index + 1 }));
  await tx.query(INSERT_CASES, [actor.access.tenantId, versionId, JSON.stringify(cases)]);
  await tx.query(
    `UPDATE eval.suite SET current_version = $2, version = version + 1, updated_at = now()
      WHERE id = $1`,
    [input.suite.id, number],
  );
  const suite = await findSuite(tx, actor.access, { id: input.suite.id, permission: EDIT });
  if (!suite) throw new Error('suite not readable after a new version');
  await recordSuiteChange(tx, actor, { suite, change: 'version_added', source: input.source });
  return suite;
}

export async function listVersions(db: Queryable, suiteId: string) {
  const { rows } = await db.query<VersionRow>(
    `SELECT id, number, source, note, case_count, created_by, created_at FROM eval.suite_version
      WHERE suite_id = $1 ORDER BY number DESC`,
    [suiteId],
  );
  return rows;
}

export async function readVersion(db: Queryable, input: { suiteId: string; number: number }) {
  const version = (
    await db.query<VersionRow>(
      `SELECT id, number, source, note, case_count, created_by, created_at
         FROM eval.suite_version WHERE suite_id = $1 AND number = $2`,
      [input.suiteId, input.number],
    )
  ).rows[0];
  if (!version) return undefined;
  const { rows } = await db.query<GoldenCase & { weight: string }>(
    `SELECT key, category, turns, expected, failure_signals, must_include, must_not_include, weight,
            expected_sources
       FROM eval.test_case WHERE suite_version_id = $1 ORDER BY ordinal`,
    [version.id],
  );
  return { version, cases: rows.map((row) => ({ ...row, weight: Number(row.weight) })) };
}
