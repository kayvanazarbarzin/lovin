// KEK rotation (T-417 drill): every secret wrapped by the old KEK is opened and sealed again under
// the new one — fresh DEK, and a fingerprint from the new KEK's fingerprint key — in the caller's
// transaction. `rotated_at` stays: the secret's value did not change. Revoked rows are re-wrapped
// too, so no row is left that only the retired KEK can read.
import type { PoolClient } from 'pg';
import { openSecret, sealSecret, type Kek } from './secrets.ts';

type Database = Pick<PoolClient, 'query'>;

interface SecretRow {
  tenant_id: string;
  name: string;
  ciphertext: Buffer;
  wrapped_dek: Buffer;
  kek_id: string;
}

/** Returns how many secrets were re-wrapped; rows of a third KEK make it throw (nothing kept). */
export async function rewrapSecrets(tx: Database, from: Kek, to: Kek): Promise<number> {
  if (from.id === to.id) throw new Error('the new KEK equals the current one');
  const { rows } = await tx.query<SecretRow>(
    `SELECT tenant_id, name, ciphertext, wrapped_dek, kek_id FROM conf.secret_ref
      WHERE kek_id <> $1 FOR UPDATE`,
    [to.id],
  );
  for (const row of rows) {
    const address = { tenantId: row.tenant_id, name: row.name };
    const value = openSecret(from, address, {
      ciphertext: row.ciphertext,
      wrappedDek: row.wrapped_dek,
      kekId: row.kek_id,
    });
    const sealed = sealSecret(to, address, value);
    await tx.query(
      `UPDATE conf.secret_ref SET ciphertext = $3, wrapped_dek = $4, kek_id = $5, fingerprint = $6
        WHERE tenant_id = $1 AND name = $2`,
      [
        row.tenant_id,
        row.name,
        sealed.ciphertext,
        sealed.wrappedDek,
        sealed.kekId,
        sealed.fingerprint,
      ],
    );
  }
  return rows.length;
}
