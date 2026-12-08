// Upload policy an admin sets per tenant (T-117): size limit, allowed file types and antivirus scan.
// Missing values fall back to the defaults below.
import { z } from 'zod';

export const FILES_MAX_UPLOAD_MB = 'files.max_upload_mb';
export const FILES_ALLOWED_TYPES = 'files.allowed_types';
export const FILES_ANTIVIRUS = 'files.antivirus';

/** Hard ceiling of any upload; the admin value must stay at or below it. */
export const UPLOAD_CEILING_MB = 100;
/** Type names known to @lavin/files (content signatures live there). */
export const FILE_TYPE_OPTIONS = [
  'pdf',
  'png',
  'jpeg',
  'webp',
  'txt',
  'csv',
  'docx',
  'xlsx',
  'gif',
  'mp4',
  'webm',
  'm4a',
  'weba',
  'ogg',
  'mp3',
  'woff2',
  'ttf',
  'otf',
] as const;
export type FileTypeOption = (typeof FILE_TYPE_OPTIONS)[number];

export const maxUploadSchema = z.int().min(1).max(UPLOAD_CEILING_MB);
export const allowedTypesSchema = z
  .array(z.enum(FILE_TYPE_OPTIONS))
  .min(1)
  .refine((types) => new Set(types).size === types.length, 'types must be unique');

export interface FilePolicy {
  maxBytes: number;
  allowedTypes: FileTypeOption[];
  /** `clamav`: every upload is scanned; unscanned files get no download link. */
  antivirus: 'off' | 'clamav';
}

export const FILE_POLICY_DEFAULTS = {
  maxUploadMb: 20,
  // Media and font types (T-314) stay off until an admin allows them.
  allowedTypes: ['pdf', 'png', 'jpeg', 'webp', 'txt', 'csv', 'docx', 'xlsx'],
  antivirus: 'off',
} as const;
