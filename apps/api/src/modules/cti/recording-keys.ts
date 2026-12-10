// KEK rotation (T-417 drill): re-wraps the file key of every sealed recording in object storage.
// The sealed audio itself is not touched; its key's binding (the locator) stays the same.
import { rewrapFileKey, type WrappingKey } from '@lavin/files';
import type { PoolClient } from 'pg';

interface RecordingKey {
  id: string;
  locator: string;
  wrapped_dek: Buffer;
  kek_id: string;
}

/** Returns how many recordings were re-wrapped, in the caller's transaction. */
export async function rewrapRecordings(tx: PoolClient, from: WrappingKey, to: WrappingKey) {
  const { rows } = await tx.query<RecordingKey>(
    `SELECT id, locator, wrapped_dek, kek_id FROM call.recording
      WHERE storage = 'object_store' AND kek_id <> $1 FOR UPDATE`,
    [to.id],
  );
  for (const row of rows) {
    const sealed = rewrapFileKey(
      from,
      to,
      { wrappedKey: row.wrapped_dek, kekId: row.kek_id },
      row.locator,
    );
    await tx.query('UPDATE call.recording SET wrapped_dek = $2, kek_id = $3 WHERE id = $1', [
      row.id,
      sealed.wrappedKey,
      sealed.kekId,
    ]);
  }
  return rows.length;
}
