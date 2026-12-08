// Asset library rows (ADR-008 §1/§4, PRD CNT-008, T-314). An asset belongs to a business unit and is
// reachable when that unit is in the caller's scope for the permission (else "not found"). Each
// upload is a new immutable version; metadata edits bump `version` (ETag). Every change writes an
// audit row and `content.asset.changed.v1` in its transaction.
import { scopeFilter, type Access } from '@lavin/authz';
import { createEvent, writeOutbox, type Queryable } from '@lavin/events';
import type { FileType } from '@lavin/files';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

export const ASSET_VIEW = 'content.asset.view';
export const ASSET_UPLOAD = 'content.asset.upload';
export const ASSET_DELETE = 'content.asset.delete';

export type AssetKind = 'image' | 'video' | 'audio' | 'font' | 'file';
const KINDS: Partial<Record<FileType, AssetKind>> = {
  png: 'image',
  jpeg: 'image',
  webp: 'image',
  gif: 'image',
  mp4: 'video',
  webm: 'video',
  m4a: 'audio',
  weba: 'audio',
  ogg: 'audio',
  mp3: 'audio',
  woff2: 'font',
  ttf: 'font',
  otf: 'font',
};
export const kindOf = (type: FileType): AssetKind => KINDS[type] ?? 'file';

export interface AssetRow {
  id: string;
  business_unit_id: string;
  kind: AssetKind;
  title: string;
  owner_id: string;
  usage_rights: string;
  licence_expires_at: Date | null;
  tags: string[];
  current_version: number;
  version: string;
  created_at: Date;
  updated_at: Date;
}

export interface AssetFile {
  number: number;
  object_key: string;
  file_name: string;
  file_type: string;
  media_type: string;
  size_bytes: string;
  width: number | null;
  height: number | null;
  scan_status: string;
  created_at: Date;
}

export interface Actor {
  access: Access;
  actorId: string;
  correlationId: string;
}

const COLUMNS = `a.id, a.business_unit_id, a.kind, a.title, a.owner_id, a.usage_rights,
  a.licence_expires_at, a.tags, a.current_version, a.version, a.created_at, a.updated_at`;
export const ASSET_RETURNING = COLUMNS;
const FILE_COLUMNS = `v.number, v.object_key, v.file_name, v.file_type, v.media_type, v.size_bytes,
  v.width, v.height, v.scan_status, v.created_at`;

export const assetScope = (access: Access, permission: string, firstParameter: number) =>
  scopeFilter(access, permission, {
    columns: { tenant: 'a.tenant_id', businessUnit: 'a.business_unit_id' },
    firstParameter,
  });

export interface AssetFilter {
  tag?: string | undefined;
  kind?: AssetKind | undefined;
  search?: string | undefined;
  /** Only this unit (still inside the caller's scope), e.g. images for a draft (T-315). */
  businessUnitId?: string | undefined;
}

export async function listAssets(db: Queryable, access: Access, filter: AssetFilter) {
  const scope = assetScope(access, ASSET_VIEW, 5);
  const { rows } = await db.query<AssetRow & { file: AssetFile }>(
    `SELECT ${COLUMNS}, row_to_json(f) AS file
       FROM cntn.asset a
       JOIN LATERAL (SELECT ${FILE_COLUMNS} FROM cntn.asset_version v
                      WHERE v.asset_id = a.id AND v.number = a.current_version) f ON true
      WHERE a.deleted_at IS NULL AND ($1::text IS NULL OR $1 = ANY (a.tags))
        AND ($2::text IS NULL OR a.kind = $2)
        AND ($3::text IS NULL OR a.title ILIKE '%' || $3 || '%')
        AND ($4::uuid IS NULL OR a.business_unit_id = $4) AND ${scope.text}
      ORDER BY a.updated_at DESC, a.id LIMIT 200`,
    [
      filter.tag ?? null,
      filter.kind ?? null,
      filter.search ?? null,
      filter.businessUnitId ?? null,
      ...scope.values,
    ],
  );
  return rows.map((row) => ({ ...row, file: fileFromJson(row.file) }));
}

/** row_to_json turns timestamps into strings; give the file row its Date back. */
const fileFromJson = (file: AssetFile): AssetFile => ({
  ...file,
  created_at: new Date(file.created_at),
});

export async function findAsset(
  db: Queryable,
  access: Access,
  input: { id: string; permission: string; lock?: boolean },
) {
  const scope = assetScope(access, input.permission, 2);
  const { rows } = await db.query<AssetRow>(
    `SELECT ${COLUMNS} FROM cntn.asset a
      WHERE a.id = $1 AND a.deleted_at IS NULL AND ${scope.text} ${input.lock ? 'FOR UPDATE' : ''}`,
    [input.id, ...scope.values],
  );
  return rows[0];
}

export async function assetFiles(db: Queryable, assetId: string) {
  const { rows } = await db.query<AssetFile>(
    `SELECT ${FILE_COLUMNS} FROM cntn.asset_version v WHERE v.asset_id = $1 ORDER BY v.number DESC`,
    [assetId],
  );
  return rows;
}

/** Audit + `content.asset.changed.v1` at the asset's version, in the caller's transaction. */
export async function recordAsset(
  tx: ClientBase,
  actor: Actor,
  input: { asset: AssetRow; action: string; changes: Record<string, unknown> },
) {
  const { asset } = input;
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: input.action,
    entity_type: 'content.asset',
    entity_id: asset.id,
    changes: input.changes,
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: actor.access.tenantId,
      event_type: 'content.asset.changed.v1',
      schema_version: 1,
      aggregate_type: 'asset',
      aggregate_id: asset.id,
      aggregate_version: Number(asset.version),
      correlation_id: actor.correlationId,
      actor: { type: 'user', id: actor.actorId },
      payload: {
        asset_id: asset.id,
        business_unit_id: asset.business_unit_id,
        kind: asset.kind,
        current_version: asset.current_version,
        deleted: input.action === ASSET_DELETE,
      },
    }),
  );
}

export type AssetUse = 'usable' | 'missing' | 'licence_expired';

/**
 * Whether an asset may go into a new draft or publication at `at`: it must exist in the tenant
 * (and in `businessUnitId` when given), not be deleted, and its licence must not have expired
 * (drafts T-315, publish T-324).
 */
export async function assetUse(
  db: Queryable,
  input: { tenantId: string; assetId: string; at: Date; businessUnitId?: string },
): Promise<AssetUse> {
  const { rows } = await db.query<{ expired: boolean }>(
    `SELECT coalesce(licence_expires_at <= $3, false) AS expired FROM cntn.asset
      WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL
        AND ($4::uuid IS NULL OR business_unit_id = $4)`,
    [input.assetId, input.tenantId, input.at, input.businessUnitId ?? null],
  );
  const row = rows[0];
  if (!row) return 'missing';
  return row.expired ? 'licence_expired' : 'usable';
}
