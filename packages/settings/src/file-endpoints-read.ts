// Reads the active `files.storage` / `files.antivirus_endpoint` (T-349). The shapes match
// @lavin/files' ObjectStoreConfig and clamd address without importing it.
import {
  antivirusEndpointSchema,
  FILES_ANTIVIRUS_ENDPOINT,
  FILES_STORAGE,
  fileStorageSchema,
  type FileStorageSetting,
} from './file-endpoints.ts';
import { readSecret, type Kek } from './secrets.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

export interface StoreEndpoint {
  endpoint: string;
  publicUrl?: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}
export interface FileEndpoints {
  store: StoreEndpoint | null;
  clamd: { host: string; port: number } | null;
}

/** The store a `files.storage` value describes, with its secret key read for `tenantId`. */
export async function storeEndpoint(
  db: Database,
  kek: Kek,
  input: { tenantId: string; value: FileStorageSetting },
): Promise<StoreEndpoint> {
  const { value, tenantId } = input;
  const secret = await readSecret(db, kek, { tenantId, name: value.secret_key_secret });
  // Never fall back to another store silently: a missing key is an error the admin must fix.
  if (!secret) throw new Error(`files.storage: secret ${value.secret_key_secret} is not set`);
  return {
    endpoint: value.endpoint,
    ...(value.public_url ? { publicUrl: value.public_url } : {}),
    bucket: value.bucket,
    accessKeyId: value.access_key,
    secretAccessKey: secret,
  };
}

/** Active endpoints; a slot is null while unset (callers then use `.env`). */
export async function readFileEndpoints(
  db: Database,
  kek: Kek,
  tenantId: string,
): Promise<FileEndpoints> {
  const keys = [FILES_STORAGE, FILES_ANTIVIRUS_ENDPOINT];
  const values = await activeValues(db, tenantId, 'prod', keys);
  const storage = fileStorageSchema.safeParse(values.get(FILES_STORAGE)?.value);
  const antivirus = antivirusEndpointSchema.safeParse(values.get(FILES_ANTIVIRUS_ENDPOINT)?.value);
  return {
    store: storage.success ? await storeEndpoint(db, kek, { tenantId, value: storage.data }) : null,
    clamd: antivirus.success ? antivirus.data : null,
  };
}
