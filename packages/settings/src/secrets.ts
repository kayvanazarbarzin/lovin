// Envelope encryption for conf.secret_ref. Each secret gets its own random 256-bit DEK
// (AES-256-GCM, bound to tenant and name as AAD); the DEK is wrapped by the KEK, 32 random bytes
// read from a file mounted read-only. Plaintext never leaves this module except via readSecret.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { PoolClient } from 'pg';

type Database = Pick<PoolClient, 'query'>;
const IV = 12;
const TAG = 16;

export interface Kek {
  /** Stored with each secret so a later KEK rotation can find what it must re-wrap. */
  id: string;
  key: Buffer;
  fingerprintKey: Buffer;
}

export interface SecretAddress {
  tenantId: string;
  name: string;
}

export function kekFromBytes(key: Buffer): Kek {
  if (key.length !== 32) throw new Error('KEK must be 32 bytes');
  return {
    id: 'file:' + createHash('sha256').update(key).digest('hex').slice(0, 16),
    key,
    fingerprintKey: Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), 'lavin fingerprint', 32)),
  };
}

/** The file holds the KEK as base64 (generate: `openssl rand -base64 32`). */
export async function loadKek(path: string): Promise<Kek> {
  const content = (await readFile(path, 'utf8')).trim();
  const key = Buffer.from(content, 'base64');
  if (key.toString('base64') !== content) throw new Error('KEK file must contain base64');
  return kekFromBytes(key);
}

function seal(key: Buffer, plaintext: Buffer, aad: string): Buffer {
  const iv = randomBytes(IV);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function open(key: Buffer, sealed: Buffer, aad: string): Buffer {
  // A fixed tag length: a shortened tag would otherwise be accepted (CWE-310, semgrep).
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, IV), {
    authTagLength: TAG,
  });
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(sealed.subarray(IV, IV + TAG));
  return Buffer.concat([decipher.update(sealed.subarray(IV + TAG)), decipher.final()]);
}

const aadOf = (address: SecretAddress) => JSON.stringify([address.tenantId, address.name]);

/** Keyed hash: safe to show, and equal values in one tenant give equal fingerprints. */
export function fingerprintOf(kek: Kek, address: SecretAddress, value: string): string {
  const mac = createHmac('sha256', kek.fingerprintKey).update(address.tenantId + '\0' + value);
  return 'hmac:' + mac.digest('hex').slice(0, 16);
}

export function sealSecret(kek: Kek, address: SecretAddress, value: string) {
  const dek = randomBytes(32);
  try {
    return {
      ciphertext: seal(dek, Buffer.from(value, 'utf8'), aadOf(address)),
      wrappedDek: seal(kek.key, dek, kek.id + aadOf(address)),
      kekId: kek.id,
      fingerprint: fingerprintOf(kek, address, value),
    };
  } finally {
    dek.fill(0);
  }
}

export function openSecret(
  kek: Kek,
  address: SecretAddress,
  sealed: { ciphertext: Buffer; wrappedDek: Buffer; kekId: string },
): string {
  if (sealed.kekId !== kek.id) throw new Error('secret is wrapped by another KEK');
  const dek = open(kek.key, sealed.wrappedDek, kek.id + aadOf(address));
  try {
    return open(dek, sealed.ciphertext, aadOf(address)).toString('utf8');
  } finally {
    dek.fill(0);
  }
}

/** Creates or rotates a secret; only the fingerprint and rotation time come back. */
export async function storeSecret(
  tx: Database,
  kek: Kek,
  address: SecretAddress,
  value: string,
): Promise<{ fingerprint: string; rotated_at: Date }> {
  const sealed = sealSecret(kek, address, value);
  const { rows } = await tx.query<{ fingerprint: string; rotated_at: Date }>(
    `INSERT INTO conf.secret_ref (tenant_id, name, ciphertext, wrapped_dek, kek_id, fingerprint)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (tenant_id, name) DO UPDATE SET ciphertext = excluded.ciphertext,
       wrapped_dek = excluded.wrapped_dek, kek_id = excluded.kek_id,
       fingerprint = excluded.fingerprint, rotated_at = now(), revoked_at = NULL
     RETURNING fingerprint, rotated_at`,
    [
      address.tenantId,
      address.name,
      sealed.ciphertext,
      sealed.wrappedDek,
      sealed.kekId,
      sealed.fingerprint,
    ],
  );
  return rows[0] as { fingerprint: string; rotated_at: Date };
}

/** For engine adapters only; never send the result to a browser, log or prompt. */
export async function readSecret(
  db: Database,
  kek: Kek,
  address: SecretAddress,
): Promise<string | null> {
  const { rows } = await db.query<{ ciphertext: Buffer; wrapped_dek: Buffer; kek_id: string }>(
    `SELECT ciphertext, wrapped_dek, kek_id FROM conf.secret_ref
      WHERE tenant_id = $1 AND name = $2 AND revoked_at IS NULL`,
    [address.tenantId, address.name],
  );
  const row = rows[0];
  if (!row) return null;
  return openSecret(kek, address, {
    ciphertext: row.ciphertext,
    wrappedDek: row.wrapped_dek,
    kekId: row.kek_id,
  });
}

export async function secretFingerprints(
  db: Database,
  tenantId: string,
  names: string[],
): Promise<Map<string, string>> {
  const { rows } = await db.query<{ name: string; fingerprint: string }>(
    `SELECT name, fingerprint FROM conf.secret_ref
      WHERE tenant_id = $1 AND name = ANY($2) AND revoked_at IS NULL`,
    [tenantId, names],
  );
  return new Map(rows.map((row) => [row.name, row.fingerprint]));
}
