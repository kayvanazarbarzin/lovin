// Call recordings (T-218, ADR-005 §CTI 6). The PBX records each call into
// `<directory>/<connection id>/<linkedid>.wav` (dialplan: `MixMonitor(${CHANNEL(linkedid)}.wav)` in
// the connection's folder); the folder is mounted read-only here. After a call ends, its file
// becomes a `pbx` reference with the tenant's retention, then a sealed copy in the object store
// (`object_store`). Browsers never see either location: the API issues one-time links.
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { sealFile, type ObjectStore, type WrappingKey } from '@lavin/files';
import { readRecordingRetention } from '@lavin/settings';
import type { Pool, PoolClient } from 'pg';

export interface RecordingCopier {
  pool: Pool;
  store: ObjectStore;
  kek: WrappingKey;
  /** Mounted PBX recording folder. */
  directory: string;
  /** Wait after the call ends so the PBX has closed the file; default 5 s. */
  settleMs?: number;
}

/** Calls whose file may still appear: ended within the last hour and without a reference. */
const ENDED = `
  SELECT c.id, c.tenant_id, c.connection_id, c.linkedid
    FROM call.call c
   WHERE c.ended_at > now() - interval '1 hour'
     AND c.ended_at <= now() - make_interval(secs => $1)
     AND NOT EXISTS (SELECT 1 FROM call.recording r WHERE r.call_id = c.id)`;

const REFERENCE = `
  INSERT INTO call.recording (tenant_id, call_id, storage, locator, retain_until)
  SELECT tenant_id, id, 'pbx', $2, started_at + make_interval(days => $3)
    FROM call.call WHERE id = $1
  ON CONFLICT (call_id, locator) DO NOTHING`;

// Linkedids are `<epoch>.<sequence>`, or the dial request's id for a call dialed from Lavin (T-606);
// anything else could leave the folder.
const LINKEDID = /^([0-9]+(\.[0-9]+)?|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

async function exists(path: string) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** Adds a `pbx` reference for every recently ended call whose file is in the folder. */
export async function referenceRecordings(copier: RecordingCopier) {
  const { rows } = await copier.pool.query<{
    id: string;
    tenant_id: string;
    connection_id: string;
    linkedid: string;
  }>(ENDED, [(copier.settleMs ?? 5_000) / 1000]);
  let added = 0;
  for (const call of rows) {
    if (!LINKEDID.test(call.linkedid)) continue;
    const locator = `${call.connection_id}/${call.linkedid}.wav`;
    if (!(await exists(join(copier.directory, locator)))) continue;
    const days = await readRecordingRetention(copier.pool, call.tenant_id);
    added += (await copier.pool.query(REFERENCE, [call.id, locator, days])).rowCount ?? 0;
  }
  return added;
}

interface PendingRow {
  id: string;
  tenant_id: string;
  locator: string;
}

async function readSource(copier: RecordingCopier, row: PendingRow) {
  try {
    return await readFile(join(copier.directory, row.locator));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function copyOne(copier: RecordingCopier, tx: PoolClient, row: PendingRow) {
  const bytes = await readSource(copier, row);
  // Removed on the PBX before it was copied: nothing is left to serve, and retrying would block
  // the recordings behind it.
  if (!bytes) {
    await tx.query('UPDATE call.recording SET deleted_at = now() WHERE id = $1', [row.id]);
    return;
  }
  const key = `${row.tenant_id}/recordings/${row.id}`;
  const sealed = sealFile(copier.kek, bytes, key);
  await copier.store.put(key, sealed.body, 'application/octet-stream');
  await tx.query(
    `UPDATE call.recording
        SET storage = 'object_store', locator = $2, sha256 = $3, kek_id = $4, wrapped_dek = $5
      WHERE id = $1`,
    [
      row.id,
      key,
      createHash('sha256').update(bytes).digest('hex'),
      sealed.kekId,
      sealed.wrappedKey,
    ],
  );
}

/** Copies one `pbx` reference into the object store; false when none is waiting. A claimed row
 * is locked, so two gateways never copy the same file. */
export async function copyNextRecording(copier: RecordingCopier): Promise<boolean> {
  const tx = await copier.pool.connect();
  try {
    await tx.query('BEGIN');
    const { rows } = await tx.query<PendingRow>(
      `SELECT id, tenant_id, locator FROM call.recording
        WHERE storage = 'pbx' AND deleted_at IS NULL AND retain_until > now()
        ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
    );
    const row = rows[0];
    if (row) await copyOne(copier, tx, row);
    await tx.query('COMMIT');
    return row !== undefined;
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}

/** One pass: new references, then every waiting copy. */
export async function collectRecordings(copier: RecordingCopier) {
  await referenceRecordings(copier);
  while (await copyNextRecording(copier));
}
