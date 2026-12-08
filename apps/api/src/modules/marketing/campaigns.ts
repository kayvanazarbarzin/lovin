// Campaigns (ADR-008 §2, PRD MKT-002, T-320): belong to a workspace and inherit its business unit;
// scope columns are business unit, team and owner. Status moves (approval, run) come with T-325,
// so edits here change only the plan fields. Hidden rows are "not found".
import { scopeFilter, type Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import {
  insertRow,
  json,
  merge,
  recordChange,
  rowAllowed,
  updateColumns,
  validPeriod,
  CREATE,
  EDIT,
  VIEW,
  type Actor,
  type Patch,
  type UpdateResult,
} from './records.ts';
import type { Budget } from './workspaces.ts';

export interface CampaignFields {
  name: string;
  objective: string;
  team_id: string | null;
  budget: Budget | null;
  kpis: { key: string; target: number }[];
  starts_at: Date;
  ends_at: Date;
}

export interface CampaignRow extends Omit<CampaignFields, 'budget'> {
  id: string;
  workspace_id: string;
  business_unit_id: string;
  owner_id: string;
  status: string;
  budget_amount: string | null;
  currency: string;
  version: string;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `c.id, c.workspace_id, c.business_unit_id, c.team_id, c.owner_id, c.name,
  c.objective, c.status, c.budget_amount, c.currency, c.kpis, c.starts_at, c.ends_at, c.version,
  c.created_at, c.updated_at`;
const RETURNING = COLUMNS.replaceAll('c.', 'x.');

const campaignScope = (access: Access, permission: string, firstParameter: number) =>
  scopeFilter(access, permission, {
    columns: {
      tenant: 'c.tenant_id',
      businessUnit: 'c.business_unit_id',
      team: 'c.team_id',
      owner: 'c.owner_id',
    },
    firstParameter,
  });

export async function listCampaigns(
  db: Queryable,
  access: Access,
  filter: { workspaceId?: string | undefined },
) {
  const scope = campaignScope(access, VIEW, 2);
  const { rows } = await db.query<CampaignRow>(
    `SELECT ${COLUMNS} FROM mktg.campaign c
      WHERE ($1::uuid IS NULL OR c.workspace_id = $1) AND ${scope.text}
      ORDER BY c.starts_at DESC, c.id LIMIT 500`,
    [filter.workspaceId ?? null, ...scope.values],
  );
  return rows;
}

export async function findCampaign(
  db: Queryable,
  access: Access,
  input: { id: string; permission: string; lock?: boolean },
) {
  const scope = campaignScope(access, input.permission, 2);
  const { rows } = await db.query<CampaignRow>(
    `SELECT ${COLUMNS} FROM mktg.campaign c WHERE c.id = $1 AND ${scope.text}
      ${input.lock ? 'FOR UPDATE' : ''}`,
    [input.id, ...scope.values],
  );
  return rows[0];
}

/** A team of the campaign's business unit (null = no team). */
async function teamFits(db: Queryable, input: { teamId: string | null; unitId: string }) {
  if (input.teamId === null) return true;
  const { rows } = await db.query(
    'SELECT 1 FROM orgs.team WHERE id = $1 AND business_unit_id = $2',
    [input.teamId, input.unitId],
  );
  return rows.length === 1;
}

function columnsOf(fields: Patch<CampaignFields>) {
  const columns: Record<string, unknown> = {};
  for (const key of ['name', 'objective', 'team_id', 'starts_at', 'ends_at'] as const) {
    if (fields[key] !== undefined) columns[key] = fields[key];
  }
  if (fields.kpis) columns['kpis'] = json(fields.kpis);
  if (fields.budget !== undefined) {
    columns['budget_amount'] = fields.budget?.amount ?? null;
    if (fields.budget) columns['currency'] = fields.budget.currency;
  }
  return columns;
}

const eventPayload = (row: CampaignRow) => ({
  campaign_id: row.id,
  workspace_id: row.workspace_id,
  business_unit_id: row.business_unit_id,
  team_id: row.team_id,
  owner_id: row.owner_id,
  name: row.name,
  status: row.status,
});

export type CreateResult =
  { kind: 'created'; row: CampaignRow } | { kind: 'denied' } | { kind: 'invalid'; code: string };

/** The workspace must already be visible to the caller (checked by the route). */
export async function createCampaign(
  tx: ClientBase,
  actor: Actor,
  input: { workspace: { id: string; business_unit_id: string }; fields: CampaignFields },
): Promise<CreateResult> {
  const unitId = input.workspace.business_unit_id;
  const teamId = input.fields.team_id;
  if (!(await teamFits(tx, { teamId, unitId }))) return { kind: 'invalid', code: 'UNKNOWN_TEAM' };
  const scope = { businessUnitId: unitId, teamId, ownerId: actor.actorId };
  if (!(await rowAllowed(tx, actor.access, { permission: CREATE, ...scope })))
    return { kind: 'denied' };
  const row = await insertRow<CampaignRow>(
    tx,
    { table: 'mktg.campaign', returning: RETURNING },
    {
      tenant_id: actor.access.tenantId,
      business_unit_id: unitId,
      workspace_id: input.workspace.id,
      owner_id: actor.actorId,
      ...columnsOf(input.fields),
    },
  );
  await recordChange(tx, actor, {
    entity: 'campaign',
    kind: 'created',
    id: row.id,
    version: Number(row.version),
    payload: eventPayload(row),
    changes: { created: true, name: row.name },
  });
  return { kind: 'created', row };
}

/** Checks for the merged row: period, team of the unit, and still inside the edit scope. */
async function checkEdit(tx: ClientBase, actor: Actor, merged: CampaignRow) {
  if (!validPeriod(merged.starts_at, merged.ends_at))
    return { kind: 'invalid', code: 'INVALID_PERIOD' } as const;
  const unitId = merged.business_unit_id;
  if (!(await teamFits(tx, { teamId: merged.team_id, unitId })))
    return { kind: 'invalid', code: 'UNKNOWN_TEAM' } as const;
  const scope = { businessUnitId: unitId, teamId: merged.team_id, ownerId: merged.owner_id };
  if (!(await rowAllowed(tx, actor.access, { permission: EDIT, ...scope })))
    return { kind: 'denied' } as const;
  return null;
}

export async function updateCampaign(
  tx: ClientBase,
  actor: Actor,
  input: { id: string; version: number; fields: Patch<CampaignFields> },
): Promise<UpdateResult<CampaignRow>> {
  const current = await findCampaign(tx, actor.access, {
    id: input.id,
    permission: EDIT,
    lock: true,
  });
  if (!current) return { kind: 'missing' };
  if (Number(current.version) !== input.version) return { kind: 'stale' };
  const refusal = await checkEdit(tx, actor, merge(current, input.fields));
  if (refusal) return refusal;
  const row = await updateColumns<CampaignRow>(
    tx,
    { table: 'mktg.campaign', id: input.id, returning: RETURNING },
    columnsOf(input.fields),
  );
  await recordChange(tx, actor, {
    entity: 'campaign',
    kind: 'updated',
    id: row.id,
    version: Number(row.version),
    payload: eventPayload(row),
    changes: { fields: Object.keys(input.fields) },
  });
  return { kind: 'updated', row };
}
