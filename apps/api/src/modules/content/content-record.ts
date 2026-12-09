// Audit row + `content.<entity>.changed.v1` for briefs, ideas (T-313), drafts (T-315), reviews
// (T-316), templates and renders (T-317) and publications (T-324), in the caller's transaction,
// plus the owner/unit scope and the optimistic-lock update they share.
import { scopeFilter, type Access } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import type { Actor } from './assets.ts';

/** Briefs and ideas: readable with brand view, written with the draft permissions. */
export const READ = 'content.brand.view';
export const CREATE = 'content.draft.create';
export const EDIT = 'content.draft.edit';

export const ownedScope = (access: Access, permission: string, firstParameter: number) =>
  scopeFilter(access, permission, {
    columns: { tenant: 'x.tenant_id', businessUnit: 'x.business_unit_id', owner: 'x.owner_id' },
    firstParameter,
  });

export interface ContentChange {
  entity: 'brief' | 'idea' | 'draft' | 'review' | 'template' | 'render' | 'publication';
  id: string;
  version: number;
  action: string;
  changes: Record<string, unknown>;
  payload: Record<string, unknown>;
}

export async function recordContent(tx: ClientBase, actor: Actor, change: ContentChange) {
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: change.action,
    entity_type: `content.${change.entity}`,
    entity_id: change.id,
    changes: change.changes,
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: actor.access.tenantId,
      event_type: `content.${change.entity}.changed.v1`,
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

/** `UPDATE … SET <columns>, version + 1` of one row; column names come from code, never input. */
export async function updateRow<Row extends object>(
  tx: ClientBase,
  target: {
    table: 'cntn.brief' | 'cntn.idea' | 'cntn.draft' | 'cntn.template';
    id: string;
    returning: string;
  },
  columns: Record<string, unknown>,
) {
  const names = Object.keys(columns);
  const sets = [
    ...names.map((name, index) => `${name} = $${index + 2}`),
    'version = x.version + 1',
  ];
  const { rows } = await tx.query<Row>(
    `UPDATE ${target.table} AS x SET ${[...sets, 'updated_at = now()'].join(', ')}
      WHERE x.id = $1 RETURNING ${target.returning}`,
    [target.id, ...names.map((name) => columns[name])],
  );
  const row = rows[0];
  if (!row) throw new Error(`${target.table} not updated`);
  return row;
}

/** Only the keys an edit actually sets (a key may be present with `undefined`). */
export function definedColumns(fields: Record<string, unknown>, keys: readonly string[]) {
  const columns: Record<string, unknown> = {};
  for (const key of keys) if (fields[key] !== undefined) columns[key] = fields[key];
  return columns;
}
