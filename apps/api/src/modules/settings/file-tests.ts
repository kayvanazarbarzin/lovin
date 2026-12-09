// Test actions of `files.storage` and `files.antivirus_endpoint` (T-349): a probe object is written,
// read back and deleted in the candidate bucket; clamd must answer PING. Reasons are short codes.
import { randomUUID } from 'node:crypto';
import { objectStore, pingClamd, type ObjectStore } from '@lavin/files';
import {
  antivirusEndpointSchema,
  FILES_ANTIVIRUS_TEST,
  FILES_STORAGE_TEST,
  fileStorageSchema,
  storeEndpoint,
  type Kek,
} from '@lavin/settings';
import type { Pool } from 'pg';
import type { TestAction, TestResult } from './service.ts';

async function probe(store: ObjectStore): Promise<TestResult> {
  try {
    await store.ensureBucket();
  } catch {
    return { ok: false, reason: 'bucket_unreachable' };
  }
  const key = `lavin-settings-probe/${randomUUID()}`;
  const body = Buffer.from('lavin storage probe');
  try {
    await store.put(key, body, 'text/plain');
    const read = await store.get(key);
    await store.remove(key);
    return read.equals(body) ? { ok: true } : { ok: false, reason: 'object_mismatch' };
  } catch {
    return { ok: false, reason: 'object_roundtrip_failed' };
  }
}

export function fileEndpointTests(deps: { pool: Pool; kek: Kek }): Record<string, TestAction> {
  const storage: TestAction = async ({ value, tenantId }) => {
    const parsed = fileStorageSchema.safeParse(value);
    if (!parsed.success) return { ok: false, reason: 'invalid_value' };
    const input = { tenantId, value: parsed.data };
    const endpoint = await storeEndpoint(deps.pool, deps.kek, input).catch(() => null);
    if (!endpoint) return { ok: false, reason: 'secret_missing' };
    return probe(objectStore(endpoint));
  };
  const antivirus: TestAction = async ({ value }) => {
    const parsed = antivirusEndpointSchema.safeParse(value);
    if (!parsed.success) return { ok: false, reason: 'invalid_value' };
    const failure = await pingClamd(parsed.data);
    return failure ? { ok: false, reason: 'clamd_unreachable' } : { ok: true };
  };
  return { [FILES_STORAGE_TEST]: storage, [FILES_ANTIVIRUS_TEST]: antivirus };
}
