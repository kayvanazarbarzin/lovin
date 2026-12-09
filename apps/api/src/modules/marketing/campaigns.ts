// Campaigns (ADR-008 §2, PRD MKT-002, T-320): belong to a workspace and inherit its business unit;
// scope columns are business unit, team and owner. Edits change only the plan fields, and only
// before approval (draft, rework, rejected; in rework not the period or team, which the run's
// timers and cards hold); stage moves are BPM-CAMPAIGN-01's (T-325, campaign-review.ts). Hidden
// rows are "not found".
import { scopeFilter, type Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import {
  insertRow,
  json,
  merge,
  recordChange,
  rowAllowed,
  teamFits,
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
  submitted_by: string | null;
  approved_by: string | null;
  budget_amount: string | null;
  currency: string;
  version: string;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `c.id, c.workspace_id, c.business_unit_id, c.team_id, c.owner_id, c.name,
  c.objective, c.status, c.submitted_by, c.approved_by, c.budget_amount, c.currency, c.kpis,
  c.starts_at, c.ends_at, c.version, c.created_at, c.updated_at`;
/** The columns of a row in `RETURNING` of a statement on `mktg.campaign AS x`. */
export const RETURNING = COLUMNS.replaceAll('c.', 'x.');
/** Stages in which the plan (campaign and touchpoints) may change; later ones are as approved. */
export const EDITABLE: ReadonlySet<string> = new Set(['draft', 'changes_requested', 'rejected']);
/** Fields the engine run holds (timers, card team): fixed during rework, free after withdrawal. */
const RUN_FIELDS = ['starts_at', 'ends_at', 'team_id'] as const;

const comparable = (value: unknown) => (value instanceof Date ? value.getTime() : value);
const changesRun = (current: CampaignRow, fields: Patch<CampaignFields>) =>
  RUN_FIELDS.some(
    (key) => fields[key] !== undefined && comparable(fields[key]) !== comparable(current[key]),
  );

/** Marks someone who changed or sent the plan; no author may approve it (campaign-hook.ts). */
export async function addAuthor(tx: ClientBase, campaignId: string, actorId: string) {
  await tx.query(
    `UPDATE mktg.campaign SET author_ids = array_append(author_ids, $2::uuid)
      WHERE id = $1 AND NOT ($2::uuid = ANY (author_ids))`,
    [campaignId, actorId],
  );
}

export const campaignScope = (access: Access, permission: string, firstParameter: number) =>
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

export const eventPayload = (row: CampaignRow) => ({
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
): Promise<UpdateResult<CampaignRow> | { kind: 'locked' } | { kind: 'run_locked' }> {
  const current = await findCampaign(tx, actor.access, {
    id: input.id,
    permission: EDIT,
    lock: true,
  });
  if (!current) return { kind: 'missing' };
  if (Number(current.version) !== input.version) return { kind: 'stale' };
  if (!EDITABLE.has(current.status)) return { kind: 'locked' };
  if (current.status === 'changes_requested' && changesRun(current, input.fields))
    return { kind: 'run_locked' };
  const refusal = await checkEdit(tx, actor, merge(current, input.fields));
  if (refusal) return refusal;
  const row = await updateColumns<CampaignRow>(
    tx,
    { table: 'mktg.campaign', id: input.id, returning: RETURNING },
    columnsOf(input.fields),
  );
  await addAuthor(tx, row.id, actor.actorId);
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
