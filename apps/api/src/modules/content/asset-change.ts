// Asset metadata edits (optimistic lock) and soft delete (T-314). Deleted assets keep their rows
// and files for audit and for drafts that already used them; they leave lists and new uses.
import type { PoolClient } from 'pg';
import {
  ASSET_DELETE,
  ASSET_RETURNING,
  ASSET_UPLOAD,
  findAsset,
  recordAsset,
  type Actor,
  type AssetRow,
} from './assets.ts';

export interface AssetMeta {
  title?: string | undefined;
  usage_rights?: string | undefined;
  licence_expires_at?: Date | null | undefined;
  tags?: string[] | undefined;
}

export type AssetChange =
  { kind: 'changed'; asset: AssetRow } | { kind: 'missing' } | { kind: 'stale' };

const EDITABLE = ['title', 'usage_rights', 'licence_expires_at', 'tags'] as const;

export async function updateAssetMeta(
  tx: PoolClient,
  actor: Actor,
  input: { id: string; version: number; meta: AssetMeta },
): Promise<AssetChange> {
  const current = await findAsset(tx, actor.access, {
    id: input.id,
    permission: ASSET_UPLOAD,
    lock: true,
  });
  if (!current) return { kind: 'missing' };
  if (Number(current.version) !== input.version) return { kind: 'stale' };
  const names = EDITABLE.filter((name) => input.meta[name] !== undefined);
  const sets = names.map((name, index) => `${name} = $${index + 2}`);
  const { rows } = await tx.query<AssetRow>(
    `UPDATE cntn.asset AS a SET ${[...sets, 'version = a.version + 1', 'updated_at = now()'].join(', ')}
      WHERE a.id = $1 RETURNING ${ASSET_RETURNING}`,
    [input.id, ...names.map((name) => input.meta[name])],
  );
  const asset = rows[0];
  if (!asset) throw new Error('asset not updated');
  await recordAsset(tx, actor, { asset, action: ASSET_UPLOAD, changes: { fields: names } });
  return { kind: 'changed', asset };
}

export async function deleteAsset(tx: PoolClient, actor: Actor, id: string): Promise<AssetChange> {
  const current = await findAsset(tx, actor.access, { id, permission: ASSET_DELETE, lock: true });
  if (!current) return { kind: 'missing' };
  const { rows } = await tx.query<AssetRow>(
    `UPDATE cntn.asset AS a SET deleted_at = now(), version = a.version + 1, updated_at = now()
      WHERE a.id = $1 RETURNING ${ASSET_RETURNING}`,
    [id],
  );
  const asset = rows[0];
  if (!asset) throw new Error('asset not deleted');
  await recordAsset(tx, actor, { asset, action: ASSET_DELETE, changes: { deleted: true } });
  return { kind: 'changed', asset };
}
