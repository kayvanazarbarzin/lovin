// Zod shapes of the asset API (T-314). Tags are normalized Persian words; the licence expiry is an
// ISO instant stored as UTC; `licence_expired` is computed at read time.
import { normalizePersian } from '@lavin/i18n';
import { z } from 'zod';
import type { AssetFile, AssetRow } from './assets.ts';

const tag = z.string().trim().min(1).max(50).transform(normalizePersian);
const tagList = z.array(tag).max(30);
const title = z.string().trim().min(1).max(200).transform(normalizePersian);
const usageRights = z.string().trim().max(2000).transform(normalizePersian);
const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

/** Comma-separated tags in a query string (uploads carry metadata as query parameters). */
const tagCsv = z
  .string()
  .max(1600)
  .transform((value) => value.split(',').map((item) => normalizePersian(item.trim())))
  .pipe(z.array(z.string().min(1).max(50)).max(30));

export const uploadQuery = z.object({
  business_unit_id: z.guid(),
  title,
  file_name: z.string().min(1).max(255),
  usage_rights: usageRights.default(''),
  licence_expires_at: instant.optional(),
  tags: tagCsv.optional(),
});
export const versionQuery = z.object({ file_name: z.string().min(1).max(255) });
export const listQuery = z.object({
  tag: tag.optional(),
  kind: z.enum(['image', 'video', 'audio', 'font', 'file']).optional(),
  business_unit_id: z.guid().optional(),
  q: z.string().trim().min(1).max(100).transform(normalizePersian).optional(),
});
export const assetPatch = z
  .strictObject({
    title: title.optional(),
    usage_rights: usageRights.optional(),
    licence_expires_at: instant.nullable().optional(),
    tags: tagList.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'empty patch');
export const urlQuery = z.object({ version: z.coerce.number().int().min(1).optional() });

const iso = z.iso.datetime();
export const fileView = z.object({
  number: z.number().int(),
  file_name: z.string(),
  file_type: z.string(),
  media_type: z.string(),
  size_bytes: z.number().int(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  aspect_ratio: z.number().nullable(),
  scan_status: z.string(),
  created_at: iso,
});
export const assetView = z.object({
  id: z.guid(),
  business_unit_id: z.guid(),
  kind: z.string(),
  title: z.string(),
  owner_id: z.guid(),
  usage_rights: z.string(),
  licence_expires_at: iso.nullable(),
  licence_expired: z.boolean(),
  tags: z.array(z.string()),
  current_version: z.number().int(),
  version: z.number().int(),
  created_at: iso,
  updated_at: iso,
  file: fileView.optional(),
  files: z.array(fileView).optional(),
});

export const toFileView = (file: AssetFile) => ({
  ...file,
  size_bytes: Number(file.size_bytes),
  aspect_ratio:
    file.width && file.height ? Math.round((file.width / file.height) * 10_000) / 10_000 : null,
  created_at: file.created_at.toISOString(),
});

export const toAssetView = (row: AssetRow, files?: { file?: AssetFile; files?: AssetFile[] }) => ({
  ...row,
  licence_expires_at: row.licence_expires_at?.toISOString() ?? null,
  licence_expired: row.licence_expires_at !== null && row.licence_expires_at <= new Date(),
  version: Number(row.version),
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
  ...(files?.file ? { file: toFileView(files.file) } : {}),
  ...(files?.files ? { files: files.files.map(toFileView) } : {}),
});
