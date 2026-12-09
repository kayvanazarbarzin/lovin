// Object storage and antivirus endpoints (T-349): an admin sets them in the UI; the API, worker and
// CTI gateway use the active value and fall back to `.env` (S3_*, CLAMAV_*) only while it is unset.
// Both are critical (a second admin approves): either one can send every file to another server
// or switch scanning off. The S3 secret key never sits in the setting: `secret_key_secret` names a
// write-only secret (PUT /admin/secrets/{name}). Each value is tested before it becomes active.
import { z } from 'zod';
import type { SettingDefinition } from './definition.ts';

export const FILES_STORAGE = 'files.storage';
export const FILES_ANTIVIRUS_ENDPOINT = 'files.antivirus_endpoint';
/** Test hooks: bucket write/read/delete, clamd PING. */
export const FILES_STORAGE_TEST = 'files.storage_test';
export const FILES_ANTIVIRUS_TEST = 'files.antivirus_test';

/** An http(s) service address; credentials never ride in the URL (they are named secrets). */
export const endpointUrl = z
  .url({ protocol: /^https?$/ })
  .max(500)
  .refine((value) => {
    const url = new URL(value);
    return !url.username && !url.password;
  }, 'credentials belong in a named secret, not in the URL');

export const fileStorageSchema = z.strictObject({
  endpoint: endpointUrl,
  /** Browser-facing address of the same store (download links are signed for it). */
  public_url: endpointUrl.nullable().default(null),
  bucket: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,62}$/),
  access_key: z.string().trim().min(1).max(200),
  secret_key_secret: z
    .string()
    .max(128)
    .regex(/^[a-z_]+(\.[a-z0-9_]+)+$/),
});
export type FileStorageSetting = z.infer<typeof fileStorageSchema>;

export const antivirusEndpointSchema = z.strictObject({
  host: z
    .string()
    .trim()
    .min(1)
    .max(253)
    .regex(/^[A-Za-z0-9.-]+$/, 'host name or address'),
  port: z.int().min(1).max(65535).default(3310),
});
export type AntivirusEndpointSetting = z.infer<typeof antivirusEndpointSchema>;

const shared = {
  valueType: 'json',
  scope: 'global',
  sensitivity: 'critical',
  requiresRestart: false,
  requiredPermission: 'admin.integrations.manage',
} as const;

export const FILE_ENDPOINT_DEFINITIONS: readonly SettingDefinition[] = [
  { key: FILES_STORAGE, ...shared, testAction: FILES_STORAGE_TEST, labelFa: 'ذخیره‌ساز فایل (S3)' },
  {
    key: FILES_ANTIVIRUS_ENDPOINT,
    ...shared,
    testAction: FILES_ANTIVIRUS_TEST,
    labelFa: 'نشانی سرویس ضدویروس (clamd)',
  },
];

export const FILE_ENDPOINT_SCHEMAS: Record<string, z.ZodType> = {
  [FILES_STORAGE]: fileStorageSchema,
  [FILES_ANTIVIRUS_ENDPOINT]: antivirusEndpointSchema,
};
