// Marketing workspaces (ADR-008 §2, PRD MKT-001, T-320): goal, market, personas, budget, KPIs,
// owner and period per business unit. Reachable when the row's business unit or owner is in the
// caller's scope (workspaces have no team, so team grants match none); otherwise "not found".
import { scopeFilter, type Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import {
  insertRow,
  json,
  recordChange,
  rowAllowed,
  updateColumns,
  validPeriod,
  CREATE,
  VIEW,
  type Actor,
  type Patch,
  type UpdateResult,
} from './records.ts';

export interface Budget {
  amount: string;
  currency: string;
}

export interface WorkspaceFields {
  name: string;
  goal: string;
  market: string;
  personas: { name: string; description: string }[];
  budget: Budget | null;
  kpis: { key: string; target: number }[];
  starts_at: Date;
  ends_at: Date;
}

export interface WorkspaceRow extends Omit<WorkspaceFields, 'budget'> {
  id: string;
  business_unit_id: string;
  owner_id: string;
  budget_amount: string | null;
  currency: string;
  version: string;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `w.id, w.business_unit_id, w.owner_id, w.name, w.goal, w.market, w.personas,
  w.budget_amount, w.currency, w.kpis, w.starts_at, w.ends_at, w.version, w.created_at,
  w.updated_at`;
const RETURNING = COLUMNS.replaceAll('w.', 'x.');

const workspaceScope = (access: Access, permission: string, firstParameter: number) =>
  scopeFilter(access, permission, {
    columns: { tenant: 'w.tenant_id', businessUnit: 'w.business_unit_id', owner: 'w.owner_id' },
    firstParameter,
  });

export async function listWorkspaces(db: Queryable, access: Access) {
  const scope = workspaceScope(access, VIEW, 1);
  const { rows } = await db.query<WorkspaceRow>(
    `SELECT ${COLUMNS} FROM mktg.workspace w WHERE ${scope.text}
      ORDER BY w.starts_at DESC, w.id LIMIT 500`,
    scope.values,
  );
  return rows;
}

export async function findWorkspace(
  db: Queryable,
  access: Access,
  input: { id: string; permission: string; lock?: boolean },
) {
  const scope = workspaceScope(access, input.permission, 2);
  const { rows } = await db.query<WorkspaceRow>(
    `SELECT ${COLUMNS} FROM mktg.workspace w WHERE w.id = $1 AND ${scope.text}
      ${input.lock ? 'FOR UPDATE' : ''}`,
    [input.id, ...scope.values],
  );
  return rows[0];
}

/** 'unknown' = no such unit in the tenant; 'denied' = a new row there is outside the create scope. */
export async function unitForCreate(
  db: Queryable,
  access: Access,
  input: { unitId: string; ownerId: string },
) {
  const { rows } = await db.query(
    'SELECT 1 FROM orgs.business_unit WHERE id = $1 AND tenant_id = $2',
    [input.unitId, access.tenantId],
  );
  if (rows.length === 0) return 'unknown' as const;
  const allowed = await rowAllowed(db, access, {
    permission: CREATE,
    businessUnitId: input.unitId,
    teamId: null,
    ownerId: input.ownerId,
  });
  return allowed ? ('allowed' as const) : ('denied' as const);
}

function columnsOf(fields: Patch<WorkspaceFields>) {
  const columns: Record<string, unknown> = {};
  for (const key of ['name', 'goal', 'market', 'starts_at', 'ends_at'] as const) {
    if (fields[key] !== undefined) columns[key] = fields[key];
  }
  if (fields.personas) columns['personas'] = json(fields.personas);
  if (fields.kpis) columns['kpis'] = json(fields.kpis);
  if (fields.budget !== undefined) {
    columns['budget_amount'] = fields.budget?.amount ?? null;
    if (fields.budget) columns['currency'] = fields.budget.currency;
  }
  return columns;
}

const eventPayload = (row: WorkspaceRow) => ({
  workspace_id: row.id,
  business_unit_id: row.business_unit_id,
  owner_id: row.owner_id,
  name: row.name,
});

export async function createWorkspace(
  tx: ClientBase,
  actor: Actor,
  input: { businessUnitId: string; fields: WorkspaceFields },
) {
  const columns = {
    tenant_id: actor.access.tenantId,
    business_unit_id: input.businessUnitId,
    owner_id: actor.actorId,
    ...columnsOf(input.fields),
  };
  const row = await insertRow<WorkspaceRow>(
    tx,
    { table: 'mktg.workspace', returning: RETURNING },
    columns,
  );
  await recordChange(tx, actor, {
    entity: 'workspace',
    kind: 'created',
    id: row.id,
    version: Number(row.version),
    payload: eventPayload(row),
    changes: { created: true, name: row.name },
  });
  return row;
}

export async function updateWorkspace(
  tx: ClientBase,
  actor: Actor,
  input: { id: string; version: number; fields: Patch<WorkspaceFields>; permission: string },
): Promise<UpdateResult<WorkspaceRow>> {
  const current = await findWorkspace(tx, actor.access, {
    id: input.id,
    permission: input.permission,
    lock: true,
  });
  if (!current) return { kind: 'missing' };
  if (Number(current.version) !== input.version) return { kind: 'stale' };
  const startsAt = input.fields.starts_at ?? current.starts_at;
  if (!validPeriod(startsAt, input.fields.ends_at ?? current.ends_at))
    return { kind: 'invalid', code: 'INVALID_PERIOD' };
  const row = await updateColumns<WorkspaceRow>(
    tx,
    { table: 'mktg.workspace', id: input.id, returning: RETURNING },
    columnsOf(input.fields),
  );
  await recordChange(tx, actor, {
    entity: 'workspace',
    kind: 'updated',
    id: row.id,
    version: Number(row.version),
    payload: eventPayload(row),
    changes: { fields: Object.keys(input.fields) },
  });
  return { kind: 'updated', row };
}
