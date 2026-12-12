// Brand Core versions (ADR-008 §1, T-312): every save is a new draft; a second person approves a
// draft, which becomes current and retires the previous one; rollback restores an older approved
// version as a new current version. Each step locks the brand row (version numbers, one current)
// and writes audit; approve and rollback also raise the brand's version and write
// `content.brand.changed.v1`, all in the caller's transaction.
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import {
  bumpBrand,
  findBrand,
  MANAGE,
  writeBrandChanged,
  type Actor,
  type BrandRow,
} from './brands.ts';
import type { AiMeta } from './ai-copy.ts';
import type { CoreSections } from './core-sections.ts';

export interface CoreVersionRow {
  id: string;
  brand_id: string;
  number: number;
  sections: CoreSections;
  status: 'draft' | 'approved' | 'retired';
  restored_from: string | null;
  created_by: string;
  created_at: Date;
  approved_by: string | null;
  approved_at: Date | null;
  /** Provenance when the draft is an AI suggestion (T-527). */
  ai: AiMeta | null;
}

export type CoreStepResult =
  | { kind: 'done'; version: CoreVersionRow }
  | { kind: 'missing' | 'version_missing' | 'state' | 'same_author' };

const COLUMNS = `v.id, v.brand_id, v.number, v.sections, v.status, v.restored_from, v.created_by,
  v.created_at, v.approved_by, v.approved_at, v.ai`;

export async function listCoreVersions(db: Queryable, brandId: string) {
  const { rows } = await db.query<CoreVersionRow>(
    `SELECT ${COLUMNS} FROM cntn.brand_core_version v WHERE v.brand_id = $1
      ORDER BY v.number DESC LIMIT 200`,
    [brandId],
  );
  return rows;
}

const lockBrand = (tx: ClientBase, actor: Actor, id: string) =>
  findBrand(tx, actor.access, { id, permission: MANAGE, lock: true });

async function audit(tx: ClientBase, actor: Actor, input: { step: string; row: CoreVersionRow }) {
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: `content.brand.core.${input.step}`,
    entity_type: 'content.brand_core_version',
    entity_id: input.row.id,
    changes: {
      brand_id: input.row.brand_id,
      number: input.row.number,
      status: input.row.status,
      restored_from: input.row.restored_from,
    },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
}

async function insertVersion(
  tx: ClientBase,
  actor: Actor,
  input: { brand: BrandRow; sections: CoreSections; restoredFrom?: string },
) {
  const restored = input.restoredFrom !== undefined;
  const { rows } = await tx.query<CoreVersionRow>(
    `INSERT INTO cntn.brand_core_version AS v
       (tenant_id, business_unit_id, brand_id, number, sections, status, restored_from,
        created_by, approved_by, approved_at)
     SELECT $1, $2, $3, coalesce(max(number), 0) + 1, $4, $5, $6, $7, $8, $9
       FROM cntn.brand_core_version WHERE brand_id = $3
     RETURNING ${COLUMNS}`,
    [
      actor.access.tenantId,
      input.brand.business_unit_id,
      input.brand.id,
      JSON.stringify(input.sections),
      restored ? 'approved' : 'draft',
      input.restoredFrom ?? null,
      actor.actorId,
      restored ? actor.actorId : null,
      restored ? new Date() : null,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error('core version not inserted');
  return row;
}

/** Saves the sections as the brand's next draft version. */
export async function saveCoreVersion(
  tx: ClientBase,
  actor: Actor,
  input: { brandId: string; sections: CoreSections },
): Promise<CoreStepResult> {
  const brand = await lockBrand(tx, actor, input.brandId);
  if (!brand) return { kind: 'missing' };
  const version = await insertVersion(tx, actor, { brand, sections: input.sections });
  await audit(tx, actor, { step: 'save', row: version });
  return { kind: 'done', version };
}

async function findVersion(tx: ClientBase, input: { brandId: string; versionId: string }) {
  const { rows } = await tx.query<CoreVersionRow>(
    `SELECT ${COLUMNS} FROM cntn.brand_core_version v WHERE v.id = $1 AND v.brand_id = $2`,
    [input.versionId, input.brandId],
  );
  return rows[0];
}

const retireCurrent = (tx: ClientBase, brandId: string) =>
  tx.query(
    "UPDATE cntn.brand_core_version SET status = 'retired' WHERE brand_id = $1 AND status = 'approved'",
    [brandId],
  );

async function makeCurrent(
  tx: ClientBase,
  actor: Actor,
  input: { step: string; row: CoreVersionRow },
) {
  await audit(tx, actor, input);
  await writeBrandChanged(tx, actor, await bumpBrand(tx, input.row.brand_id));
  return { kind: 'done' as const, version: input.row };
}

type Target = { brandId: string; versionId: string };

/** A draft becomes current when someone other than its author approves it. */
export async function approveCoreVersion(
  tx: ClientBase,
  actor: Actor,
  target: Target,
): Promise<CoreStepResult> {
  if (!(await lockBrand(tx, actor, target.brandId))) return { kind: 'missing' };
  const version = await findVersion(tx, target);
  if (!version) return { kind: 'version_missing' };
  if (version.status !== 'draft') return { kind: 'state' };
  if (version.created_by === actor.actorId) return { kind: 'same_author' };
  await retireCurrent(tx, target.brandId);
  const { rows } = await tx.query<CoreVersionRow>(
    `UPDATE cntn.brand_core_version AS v
        SET status = 'approved', approved_by = $2, approved_at = now()
      WHERE v.id = $1 RETURNING ${COLUMNS}`,
    [version.id, actor.actorId],
  );
  const approved = rows[0];
  if (!approved) throw new Error('core version not approved');
  return makeCurrent(tx, actor, { step: 'approve', row: approved });
}

/** An earlier current version (now retired) comes back as a new current version. */
export async function rollbackCoreVersion(
  tx: ClientBase,
  actor: Actor,
  target: Target,
): Promise<CoreStepResult> {
  const brand = await lockBrand(tx, actor, target.brandId);
  if (!brand) return { kind: 'missing' };
  const version = await findVersion(tx, target);
  if (!version) return { kind: 'version_missing' };
  if (version.status !== 'retired') return { kind: 'state' };
  await retireCurrent(tx, brand.id);
  const restored = await insertVersion(tx, actor, {
    brand,
    sections: version.sections,
    restoredFrom: version.id,
  });
  return makeCurrent(tx, actor, { step: 'rollback', row: restored });
}
