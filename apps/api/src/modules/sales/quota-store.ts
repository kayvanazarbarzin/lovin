// Territories and quotas (T-503, ADR-006 §10): the audit row and the outbox event of each change,
// written in the caller's transaction, plus the reads and locks the routes share. A quota's team
// scope is its responsible team (`team_id`) and that team's business unit.
import { scopeFilter, type Access } from '@lavin/authz';
import { createEvent, writeOutboxBatch } from '@lavin/events';
import type { ClientBase, Pool } from 'pg';
import { writeAudit, type AuditStore } from '../audit/index.ts';
import type { OwnerType, QuotaRow } from './quota-schema.ts';

export const FEATURE = 'feature.sales.forecast' as const;
export const VIEW = 'sales.quota.view' as const;
export const MANAGE = 'sales.quota.manage' as const;
export const TERRITORY_EVENT = 'sale.territory.changed.v1';
export const QUOTA_EVENT = 'sale.quota.changed.v1';

export interface QuotaOptions {
  pool: Pool;
  audit: AuditStore;
}

type Db = ClientBase | Pool;
type Kind = 'created' | 'updated' | 'deleted';
const ACTIONS: Record<Kind, string> = { created: 'create', updated: 'edit', deleted: 'delete' };

export interface Change {
  access: Access;
  entity: 'territory' | 'quota';
  kind: Kind;
  id: string;
  version: number;
  facts: Record<string, unknown>;
  correlationId: string;
}

/** The audit row and the `sale.<entity>.changed.v1` event of one saved change. */
export async function recordChange(tx: ClientBase, change: Change) {
  const actor = change.access.userId ?? '';
  await writeAudit(tx, {
    tenant_id: change.access.tenantId,
    actor_type: 'user',
    actor_id: actor,
    action: `sales.${change.entity}.${ACTIONS[change.kind]}`,
    entity_type: `sale_${change.entity}`,
    entity_id: change.id,
    changes: change.facts,
    outcome: 'success',
    correlation_id: change.correlationId,
  });
  const event = createEvent({
    tenant_id: change.access.tenantId,
    event_type: change.entity === 'territory' ? TERRITORY_EVENT : QUOTA_EVENT,
    schema_version: 1,
    aggregate_type: `sale_${change.entity}`,
    aggregate_id: change.id,
    aggregate_version: change.version,
    correlation_id: change.correlationId,
    actor: { type: 'user', id: actor },
    payload: { kind: change.kind, [`${change.entity}_id`]: change.id, ...change.facts },
  });
  await writeOutboxBatch(tx, [event]);
}

/** Serializes the writes that share `key` until the transaction ends. */
export async function lock(tx: ClientBase, key: string) {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
}

export async function tenantTimeZone(db: Db, tenantId: string) {
  const { rows } = await db.query<{ timezone: string }>(
    'SELECT timezone FROM orgs.tenant WHERE id = $1',
    [tenantId],
  );
  return rows[0]?.timezone ?? 'Asia/Tehran';
}

export const QUOTA_SCOPE = {
  tenant: 'q.tenant_id',
  team: 'q.team_id',
  businessUnit: 't.business_unit_id',
};

const QUOTA_COLUMNS = `q.id, q.tenant_id, q.team_id, t.name AS team_name, q.owner_type, q.owner_id,
       CASE q.owner_type
         WHEN 'user' THEN (SELECT u.display_name FROM orgs.user_profile u WHERE u.id = q.owner_id)
         WHEN 'team' THEN (SELECT o.name FROM orgs.team o WHERE o.id = q.owner_id)
         WHEN 'territory' THEN (SELECT r.name FROM sale.territory r WHERE r.id = q.owner_id)
         ELSE (SELECT g.name FROM sale.customer_group g WHERE g.id = q.owner_id) END AS owner_name,
       q.period_kind, q.period_year, q.period_number, q.starts_at, q.ends_at,
       q.target_amount::text AS target_amount, q.currency, q.version, q.updated_at`;

/** Quota rows with their owner's and team's names; `extra` adds leading columns. */
export const quotaSelect = (extra = '') =>
  `SELECT ${extra}${QUOTA_COLUMNS} FROM sale.quota q JOIN orgs.team t ON t.id = q.team_id`;

/** A live quota and whether it lies in the caller's scope of `permission`; null when absent. */
export async function findQuota(
  db: Db,
  access: Access,
  target: { id: string; permission: typeof VIEW | typeof MANAGE; forUpdate?: boolean },
) {
  const scope = scopeFilter(access, target.permission, {
    columns: QUOTA_SCOPE,
    firstParameter: 3,
  });
  const { rows } = await db.query<QuotaRow & { allowed: boolean }>(
    `${quotaSelect(`(${scope.text}) AS allowed, `)}
      WHERE q.tenant_id = $1 AND q.id = $2 AND q.deleted_at IS NULL
      ${target.forUpdate ? 'FOR UPDATE OF q' : ''}`,
    [access.tenantId, target.id, ...scope.values],
  );
  return rows[0] ?? null;
}

export interface Span {
  tenantId: string;
  ownerType: OwnerType;
  ownerId: string;
  startsAt: Date;
  endsAt: Date;
  except?: string;
}

/** Locks the owner's quotas and tells whether a live one overlaps the span in time. */
export async function overlaps(tx: ClientBase, span: Span) {
  await lock(tx, `quota:${span.tenantId}:${span.ownerType}:${span.ownerId}`);
  const { rows } = await tx.query<{ taken: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM sale.quota
        WHERE tenant_id = $1 AND owner_type = $2 AND owner_id = $3 AND deleted_at IS NULL
          AND starts_at < $5 AND ends_at > $4 AND id IS DISTINCT FROM $6::uuid) AS taken`,
    [span.tenantId, span.ownerType, span.ownerId, span.startsAt, span.endsAt, span.except ?? null],
  );
  return rows[0]?.taken === true;
}
