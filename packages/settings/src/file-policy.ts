import {
  allowedTypesSchema,
  FILE_POLICY_DEFAULTS,
  FILES_ALLOWED_TYPES,
  FILES_ANTIVIRUS,
  FILES_MAX_UPLOAD_MB,
  maxUploadSchema,
  type FilePolicy,
} from './files.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

export async function readFilePolicy(db: Database, tenantId: string): Promise<FilePolicy> {
  const values = await activeValues(db, tenantId, 'prod', [
    FILES_MAX_UPLOAD_MB,
    FILES_ALLOWED_TYPES,
    FILES_ANTIVIRUS,
  ]);
  const value = (key: string) => values.get(key)?.value;
  const megabytes = maxUploadSchema.safeParse(value(FILES_MAX_UPLOAD_MB));
  const types = allowedTypesSchema.safeParse(value(FILES_ALLOWED_TYPES));
  return {
    maxBytes: (megabytes.success ? megabytes.data : FILE_POLICY_DEFAULTS.maxUploadMb) * 1024 * 1024,
    allowedTypes: types.success ? types.data : [...FILE_POLICY_DEFAULTS.allowedTypes],
    antivirus: value(FILES_ANTIVIRUS) === 'clamav' ? 'clamav' : 'off',
  };
}
