// Shared by workspaces, campaigns, touchpoints (ADR-008 §2, T-320) and segments (T-322): permission
// keys, the "would this new row be in my scope" check, optimistic-lock updates and the audit +
// outbox pair every change writes in its own transaction.
import { randomUUID } from 'node:crypto';
import { scopeFilter, type Access } from '@lavin/authz';
import { createEvent, writeOutbox, type Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

export const VIEW = 'marketing.campaign.view';
export const CREATE = 'marketing.campaign.create';
export const EDIT = 'marketing.campaign.edit';

export interface Actor {
  access: Access;
  actorId: string;
  correlationId: string;
}

export type Entity =
  | 'workspace'
  | 'campaign'
  | 'touchpoint'
  | 'segment'
  | 'short_link'
  | 'lead_form'
  | 'experiment'
  | 'nurture_program';

export type UpdateResult<Row> =
  | { kind: 'updated'; row: Row }
  | { kind: 'missing' }
  | { kind: 'stale' }
  | { kind: 'denied' }
  | { kind: 'invalid'; code: string };

/** Whether a row with these scope columns would match the caller's grants for `permission`. */
export async function rowAllowed(
  db: Queryable,
  access: Access,
  input: { permission: string; businessUnitId: string; teamId: string | null; ownerId: string },
) {
  const scope = scopeFilter(access, input.permission, {
    columns: { tenant: 'r.tenant_id', businessUnit: 'r.unit', team: 'r.team', owner: 'r.owner' },
    firstParameter: 5,
  });
  const { rows } = await db.query<{ allowed: boolean }>(
    `SELECT ${scope.text} AS allowed
       FROM (VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid)) AS r(tenant_id, unit, team, owner)`,
    [access.tenantId, input.businessUnitId, input.teamId, input.ownerId, ...scope.values],
  );
  return rows[0]?.allowed === true;
}

/** A team of the row's business unit (null = no team). */
export async function teamFits(db: Queryable, input: { teamId: string | null; unitId: string }) {
  if (input.teamId === null) return true;
  const { rows } = await db.query(
    'SELECT 1 FROM orgs.team WHERE id = $1 AND business_unit_id = $2',
    [input.teamId, input.unitId],
  );
  return rows.length === 1;
}

/** `INSERT` of one row; column names come from code, never input. */
export async function insertRow<Row>(
  tx: ClientBase,
  target: { table: `mktg.${Entity}`; returning: string },
  columns: Record<string, unknown>,
) {
  const names = Object.keys(columns);
  const { rows } = await tx.query<Row & object>(
    `INSERT INTO ${target.table} AS x (${names.join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')}) RETURNING ${target.returning}`,
    Object.values(columns),
  );
  const row = rows[0];
  if (!row) throw new Error(`${target.table} not created`);
  return row;
}

/** `UPDATE … SET <columns>, version + 1` on one row; column names come from code, never input. */
export async function updateColumns<Row>(
  tx: ClientBase,
  target: { table: `mktg.${Entity}`; id: string; returning: string },
  columns: Record<string, unknown>,
) {
  const names = Object.keys(columns);
  const sets = names.map((name, index) => `${name} = $${index + 2}`);
  const { rows } = await tx.query<Row & object>(
    `UPDATE ${target.table} AS x SET ${[...sets, 'version = x.version + 1', 'updated_at = now()'].join(', ')}
      WHERE x.id = $1 RETURNING ${target.returning}`,
    [target.id, ...names.map((name) => columns[name])],
  );
  const row = rows[0];
  if (!row) throw new Error(`${target.table} not updated`);
  return row;
}

export interface Change {
  entity: Entity;
  /** Audit action; default: the campaign create/edit permission. */
  action?: string;
  kind: 'created' | 'updated' | 'started' | 'stopped';
  id: string;
  version: number;
  payload: Record<string, unknown>;
  changes: Record<string, unknown>;
}

/** Audit row + `marketing.<entity>.<kind>.v1` in the caller's transaction. */
export async function recordChange(tx: ClientBase, actor: Actor, change: Change) {
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: change.action ?? (change.kind === 'created' ? CREATE : EDIT),
    entity_type: `marketing.${change.entity}`,
    entity_id: change.id,
    changes: change.changes,
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: actor.access.tenantId,
      event_type: `marketing.${change.entity}.${change.kind}.v1`,
      schema_version: 1,
      aggregate_type: change.entity,
      aggregate_id: change.id,
      aggregate_version: change.version,
      correlation_id: actor.correlationId,
      actor: { type: 'user', id: actor.actorId },
      payload: change.payload,
    }),
  );
}

/** The same audit row + event for a change the system made (campaign process, campaign run). */
export async function recordSystemChange(
  tx: ClientBase,
  change: Change & { tenantId: string; actorId: string; action: string },
) {
  const correlationId = randomUUID();
  await writeAudit(tx, {
    tenant_id: change.tenantId,
    actor_type: 'system',
    actor_id: change.actorId,
    action: change.action,
    entity_type: `marketing.${change.entity}`,
    entity_id: change.id,
    changes: change.changes,
    outcome: 'success',
    correlation_id: correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: change.tenantId,
      event_type: `marketing.${change.entity}.${change.kind}.v1`,
      schema_version: 1,
      aggregate_type: change.entity,
      aggregate_id: change.id,
      aggregate_version: change.version,
      correlation_id: correlationId,
      actor: { type: 'service', id: change.actorId },
      payload: change.payload,
    }),
  );
}

/** Period check on the merged values of an edit. */
export const validPeriod = (startsAt: Date, endsAt: Date) => endsAt.getTime() > startsAt.getTime();

/** jsonb parameters must be sent as JSON text (node-pg would turn arrays into SQL arrays). */
export const json = (value: unknown) => JSON.stringify(value);

/** An edit body: any subset of the fields (keys may be present with `undefined`). */
export type Patch<T> = { [K in keyof T]?: T[K] | undefined };

/** The stored row with the fields an edit actually sets. */
export function merge<Row extends object>(row: Row, fields: object): Row {
  const set = Object.entries(fields).filter(([, value]) => value !== undefined);
  return { ...row, ...Object.fromEntries(set) };
}
