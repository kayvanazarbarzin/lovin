// Asset uploads (T-314): POST /assets?business_unit_id=…&title=…&file_name=… (new asset) and
// POST /assets/{id}/versions?file_name=… (new file of the same kind), raw file body with its media
// type as Content-Type. The tenant file policy sets the size limit (413), the allowed types (415,
// label and signature must agree) and the antivirus: with it on, only a clean scan is stored
// (infected → 422 FILE_INFECTED, scanner down → 503). Pixel size is read from the file header.
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import {
  detectFileType,
  FILE_TYPES,
  pixelSize,
  scanBuffer,
  type ClamdConfig,
  type FileType,
  type ObjectStore,
} from '@lavin/files';
import { readFilePolicy } from '@lavin/settings';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import { sendProblem } from '../../problem.ts';
import { cleanName, readLimited } from '../../upload.ts';
import { ASSET_RETURNING, kindOf, recordAsset, type Actor, type AssetRow } from './assets.ts';

export interface ContentFiles {
  store: ObjectStore;
  /** clamd address; null while no scanner is deployed (uploads refused when antivirus is on). */
  clamd: ClamdConfig | null;
}

export interface Received {
  body: Buffer;
  fileType: FileType;
  fileName: string;
  scanStatus: 'not_scanned' | 'clean';
}

type Exchange = { request: FastifyRequest; reply: FastifyReply };

/** Reads and checks the body against the tenant file policy; null after a problem was sent. */
export async function receiveAsset(
  { request, reply }: Exchange,
  deps: { pool: Pool; files: ContentFiles; tenantId: string; fileName: string },
): Promise<Received | null> {
  const policy = await readFilePolicy(deps.pool, deps.tenantId);
  const refuse = async (status: number, code: string) => {
    if (status === 413) reply.header('connection', 'close');
    await sendProblem(request, reply, { status, code });
    return null;
  };
  if (Number(request.headers['content-length'] ?? 0) > policy.maxBytes)
    return refuse(413, 'FILE_TOO_LARGE');
  const body = await readLimited(request.body as Readable, policy.maxBytes);
  if (!body) return refuse(413, 'FILE_TOO_LARGE');
  if (!body.length) return refuse(422, 'FILE_EMPTY');
  const declared = request.headers['content-type'] ?? '';
  const fileType = detectFileType(body, declared, policy.allowedTypes);
  if (!fileType) return refuse(415, 'FILE_TYPE_NOT_ALLOWED');
  if (policy.antivirus === 'off')
    return { body, fileType, fileName: cleanName(deps.fileName), scanStatus: 'not_scanned' };
  if (!deps.files.clamd) return refuse(503, 'SCANNER_UNAVAILABLE');
  const scan = await scanBuffer(deps.files.clamd, body);
  if (scan.status === 'infected') return refuse(422, 'FILE_INFECTED');
  if (scan.status !== 'clean') return refuse(503, 'SCANNER_UNAVAILABLE');
  return { body, fileType, fileName: cleanName(deps.fileName), scanStatus: 'clean' };
}

/** Stores the bytes, runs `record` in a transaction and removes the bytes again if it fails. */
export async function storeAsset<T>(
  deps: { pool: Pool; files: ContentFiles; tenantId: string },
  file: Received,
  record: (tx: PoolClient, objectKey: string) => Promise<T>,
) {
  const objectKey = `${deps.tenantId}/assets/${randomUUID()}`;
  await deps.files.store.put(objectKey, file.body, FILE_TYPES[file.fileType].mime);
  try {
    return await transaction(deps.pool, (tx) => record(tx, objectKey));
  } catch (error) {
    await deps.files.store.remove(objectKey).catch(() => undefined);
    throw error;
  }
}

async function insertFile(
  tx: PoolClient,
  actor: Actor,
  input: { assetId: string; number: number; objectKey: string; file: Received },
) {
  const { file } = input;
  const pixels = pixelSize(file.body, file.fileType);
  await tx.query(
    `INSERT INTO cntn.asset_version (tenant_id, asset_id, number, object_key, file_name,
                                     file_type, media_type, size_bytes, width, height,
                                     scan_status, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      actor.access.tenantId,
      input.assetId,
      input.number,
      input.objectKey,
      file.fileName,
      file.fileType,
      FILE_TYPES[file.fileType].mime,
      file.body.length,
      pixels?.width ?? null,
      pixels?.height ?? null,
      file.scanStatus,
      actor.actorId,
    ],
  );
}

export interface NewAsset {
  businessUnitId: string;
  title: string;
  usageRights: string;
  licenceExpiresAt: Date | null;
  tags: string[];
}

export async function createAsset(
  tx: PoolClient,
  actor: Actor,
  input: { asset: NewAsset; file: Received; objectKey: string },
) {
  const { asset, file } = input;
  const { rows } = await tx.query<AssetRow>(
    `INSERT INTO cntn.asset AS a (tenant_id, business_unit_id, kind, title, owner_id,
                                  usage_rights, licence_expires_at, tags)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${ASSET_RETURNING}`,
    [
      actor.access.tenantId,
      asset.businessUnitId,
      kindOf(file.fileType),
      asset.title,
      actor.actorId,
      asset.usageRights,
      asset.licenceExpiresAt,
      asset.tags,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error('asset not created');
  await insertFile(tx, actor, { assetId: row.id, number: 1, objectKey: input.objectKey, file });
  await recordAsset(tx, actor, {
    asset: row,
    action: 'content.asset.upload',
    changes: { created: true, file_type: file.fileType, version: 1 },
  });
  return row;
}

/** A new file for a locked asset of the same kind (checked by the caller). */
export async function addAssetFile(
  tx: PoolClient,
  actor: Actor,
  input: { asset: AssetRow; file: Received; objectKey: string },
) {
  const number = input.asset.current_version + 1;
  await insertFile(tx, actor, { ...input, assetId: input.asset.id, number });
  const { rows } = await tx.query<AssetRow>(
    `UPDATE cntn.asset AS a SET current_version = $2, version = a.version + 1, updated_at = now()
      WHERE a.id = $1 RETURNING ${ASSET_RETURNING}`,
    [input.asset.id, number],
  );
  const row = rows[0];
  if (!row) throw new Error('asset not updated');
  await recordAsset(tx, actor, {
    asset: row,
    action: 'content.asset.upload',
    changes: { file_type: input.file.fileType, version: number },
  });
  return row;
}
