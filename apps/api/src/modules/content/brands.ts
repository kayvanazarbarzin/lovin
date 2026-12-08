// Brands (ADR-008 §1, T-311): one per business unit in cntn.brand. A brand is reachable for a
// permission when its business unit is in the caller's scope for that permission; everything else
// is "not found". Every change writes an audit row and `content.brand.changed.v1` in its transaction.
import { scopeFilter, type Access } from '@lavin/authz';
import { createEvent, writeOutbox, type Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

export const VIEW = 'content.brand.view';
export const MANAGE = 'content.brand.manage';

export interface BrandRow {
  id: string;
  business_unit_id: string;
  name: string;
  version: string;
  created_at: Date;
  updated_at: Date;
}

export interface Actor {
  access: Access;
  actorId: string;
  correlationId: string;
}

const COLUMNS = 'b.id, b.business_unit_id, b.name, b.version, b.created_at, b.updated_at';

const brandScope = (access: Access, permission: string, firstParameter: number) =>
  scopeFilter(access, permission, {
    columns: { tenant: 'b.tenant_id', businessUnit: 'b.business_unit_id' },
    firstParameter,
  });

export async function listBrands(db: Queryable, access: Access) {
  const scope = brandScope(access, VIEW, 1);
  const { rows } = await db.query<BrandRow>(
    `SELECT ${COLUMNS} FROM cntn.brand b WHERE ${scope.text} ORDER BY b.name, b.id LIMIT 500`,
    scope.values,
  );
  return rows;
}

/** The brand when its business unit is in the caller's scope for `permission`. */
export async function findBrand(
  db: Queryable,
  access: Access,
  input: { id: string; permission: string; lock?: boolean },
) {
  const scope = brandScope(access, input.permission, 2);
  const { rows } = await db.query<BrandRow>(
    `SELECT ${COLUMNS} FROM cntn.brand b WHERE b.id = $1 AND ${scope.text}
      ${input.lock ? 'FOR UPDATE' : ''}`,
    [input.id, ...scope.values],
  );
  return rows[0];
}

/** 'unknown' = no such business unit in the tenant; 'denied' = not in the caller's scope for
 * `permission` (default: brand manage). */
export async function unitAccess(
  db: Queryable,
  access: Access,
  businessUnitId: string,
  permission = MANAGE,
) {
  const scope = brandScope(access, permission, 3);
  const { rows } = await db.query<{ allowed: boolean }>(
    `SELECT ${scope.text} AS allowed
       FROM orgs.business_unit u,
            LATERAL (SELECT u.tenant_id, u.id AS business_unit_id) b
      WHERE u.id = $1 AND u.tenant_id = $2`,
    [businessUnitId, access.tenantId, ...scope.values],
  );
  const row = rows[0];
  if (!row) return 'unknown' as const;
  return row.allowed ? ('allowed' as const) : ('denied' as const);
}

/** Business units in the caller's manage scope that have no brand yet (where one can be made). */
export async function listOpenUnits(db: Queryable, access: Access) {
  const scope = brandScope(access, MANAGE, 2);
  const { rows } = await db.query<{ id: string; name: string }>(
    `SELECT u.id, u.name
       FROM orgs.business_unit u,
            LATERAL (SELECT u.tenant_id, u.id AS business_unit_id) b
      WHERE u.tenant_id = $1 AND ${scope.text}
        AND NOT EXISTS (SELECT 1 FROM cntn.brand x WHERE x.business_unit_id = u.id)
      ORDER BY u.name, u.id LIMIT 500`,
    [access.tenantId, ...scope.values],
  );
  return rows;
}

/** `content.brand.changed.v1` at the brand's current version (same transaction as the change). */
export async function writeBrandChanged(tx: ClientBase, actor: Actor, brand: BrandRow) {
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: actor.access.tenantId,
      event_type: 'content.brand.changed.v1',
      schema_version: 1,
      aggregate_type: 'brand',
      aggregate_id: brand.id,
      aggregate_version: Number(brand.version),
      correlation_id: actor.correlationId,
      actor: { type: 'user', id: actor.actorId },
      payload: { brand_id: brand.id, business_unit_id: brand.business_unit_id, name: brand.name },
    }),
  );
}

/** A brand-level change (its current core included) raises the brand's version. */
export async function bumpBrand(tx: ClientBase, id: string) {
  const { rows } = await tx.query<BrandRow>(
    `UPDATE cntn.brand AS b SET version = b.version + 1, updated_at = now()
      WHERE b.id = $1 RETURNING ${COLUMNS}`,
    [id],
  );
  const brand = rows[0];
  if (!brand) throw new Error('brand not updated');
  return brand;
}

async function recordChange(
  tx: ClientBase,
  actor: Actor,
  input: { brand: BrandRow; change: Record<string, unknown> },
) {
  const { brand, change } = input;
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: MANAGE,
    entity_type: 'content.brand',
    entity_id: brand.id,
    changes: change,
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
  await writeBrandChanged(tx, actor, brand);
}

/** The new brand, or null when the business unit already has one. */
export async function createBrand(
  tx: ClientBase,
  actor: Actor,
  input: { businessUnitId: string; name: string },
) {
  const { rows } = await tx.query<BrandRow>(
    `INSERT INTO cntn.brand AS b (tenant_id, business_unit_id, name, created_by)
     VALUES ($1, $2, $3, $4) ON CONFLICT (tenant_id, business_unit_id) DO NOTHING
     RETURNING ${COLUMNS}`,
    [actor.access.tenantId, input.businessUnitId, input.name, actor.actorId],
  );
  const brand = rows[0];
  if (!brand) return null;
  await recordChange(tx, actor, { brand, change: { created: true, name: brand.name } });
  return brand;
}

export type RenameResult =
  { kind: 'renamed'; brand: BrandRow } | { kind: 'missing' } | { kind: 'stale' };

/** Rename under optimistic lock: `version` must match the stored one. */
export async function renameBrand(
  tx: ClientBase,
  actor: Actor,
  input: { id: string; version: number; name: string },
): Promise<RenameResult> {
  const current = await findBrand(tx, actor.access, {
    id: input.id,
    permission: MANAGE,
    lock: true,
  });
  if (!current) return { kind: 'missing' };
  if (Number(current.version) !== input.version) return { kind: 'stale' };
  const { rows } = await tx.query<BrandRow>(
    `UPDATE cntn.brand AS b SET name = $2, version = b.version + 1, updated_at = now()
      WHERE b.id = $1 RETURNING ${COLUMNS}`,
    [input.id, input.name],
  );
  const brand = rows[0];
  if (!brand) throw new Error('brand not updated');
  await recordChange(tx, actor, {
    brand,
    change: { name: { from: current.name, to: brand.name } },
  });
  return { kind: 'renamed', brand };
}
