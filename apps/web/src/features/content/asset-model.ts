// Asset library view model (T-314): API shapes, the media type the browser sends per file
// extension, tag parsing and the labels the table shows. The API decides types, size and scan.
import { formatNumber, type Locale } from '@lavin/i18n';

export const ASSET_KINDS = ['image', 'video', 'audio', 'font', 'file'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export interface AssetFile {
  number: number;
  file_name: string;
  file_type: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  aspect_ratio: number | null;
  scan_status: string;
}

export interface Asset {
  id: string;
  business_unit_id: string;
  kind: AssetKind;
  title: string;
  usage_rights: string;
  licence_expires_at: string | null;
  licence_expired: boolean;
  tags: string[];
  current_version: number;
  version: number;
  file?: AssetFile;
}

export interface AssetFilter {
  tag: string;
  kind: string;
  q: string;
}

const MEDIA_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  mp3: 'audio/mpeg',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

export const ACCEPTED_ASSETS = Object.keys(MEDIA_TYPES)
  .map((extension) => `.${extension}`)
  .join(',');

export function mediaTypeOf(fileName: string): string | null {
  const extension = fileName.split('.').pop()?.toLowerCase() ?? '';
  return MEDIA_TYPES[extension] ?? null;
}

/** Tags typed as "a، b, c": split on Latin or Persian commas, trimmed, empty ones dropped. */
export function parseTags(text: string): string[] {
  const tags = text
    .split(/[,،]/u)
    .map((tag) => tag.trim())
    .filter(Boolean);
  return [...new Set(tags)];
}

export interface UploadFields {
  unitId: string;
  title: string;
  fileName: string;
  usageRights: string;
  licenceExpiresAt: string | null;
  tags: string;
}

export function uploadQuery(fields: UploadFields): string {
  const query = new URLSearchParams({
    business_unit_id: fields.unitId,
    title: fields.title.trim(),
    file_name: fields.fileName,
  });
  if (fields.usageRights.trim()) query.set('usage_rights', fields.usageRights.trim());
  if (fields.licenceExpiresAt) query.set('licence_expires_at', fields.licenceExpiresAt);
  const tags = parseTags(fields.tags);
  if (tags.length) query.set('tags', tags.join(','));
  return query.toString();
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** "۹:۱۶" for an exact small ratio, else the width/height, in the UI language's digits. */
export function ratioLabel(file: AssetFile | undefined, locale: Locale): string {
  if (!file?.width || !file.height) return '—';
  const divisor = gcd(file.width, file.height);
  const [w, h] = [file.width / divisor, file.height / divisor];
  if (w <= 32 && h <= 32) return `${formatNumber(w, locale)}:${formatNumber(h, locale)}`;
  return `${formatNumber(file.width, locale)}×${formatNumber(file.height, locale)}`;
}

/** Size in KB/MB in the UI language's digits. */
export function sizeLabel(bytes: number | undefined, locale: Locale): string {
  if (bytes === undefined) return '—';
  if (bytes < 1024 * 1024)
    return `${formatNumber(Math.max(1, Math.round(bytes / 1024)), locale)} KB`;
  return `${formatNumber(Math.round((bytes / (1024 * 1024)) * 10) / 10, locale)} MB`;
}

export function filterQuery(filter: Partial<AssetFilter>): string {
  const query = new URLSearchParams();
  for (const key of ['tag', 'kind', 'q'] as const) {
    const value = filter[key]?.trim();
    if (value) query.set(key, value);
  }
  return query.toString();
}
