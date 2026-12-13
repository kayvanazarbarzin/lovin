// Envelope encryption for stored files that must stay unreadable in the object store (call
// recordings, T-218): each file gets its own random 256-bit key (AES-256-GCM); that key is stored
// wrapped by the KEK. `aad` binds a sealed file and its wrapped key to one record. Files too large
// for memory use the streamed body of sealed-stream.ts with the same key wrapping.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const IV = 12;
const TAG = 16;

/** Structurally the KEK of @lavin/settings (32-byte key and its id). */
export interface WrappingKey {
  id: string;
  key: Buffer;
}

export interface SealedFile {
  body: Buffer;
  wrappedKey: Buffer;
  kekId: string;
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

export function sealFile(kek: WrappingKey, plaintext: Buffer, aad: string): SealedFile {
  const fileKey = randomBytes(32);
  try {
    return {
      body: seal(fileKey, plaintext, aad),
      wrappedKey: wrapFileKey(kek, fileKey, aad),
      kekId: kek.id,
    };
  } finally {
    fileKey.fill(0);
  }
}

/** The file key wrapped by the KEK, bound to `aad`. */
export function wrapFileKey(kek: WrappingKey, fileKey: Buffer, aad: string): Buffer {
  return seal(kek.key, fileKey, kek.id + aad);
}

/** The file key; throws when the KEK or the record binding does not match. */
export function unwrapFileKey(
  kek: WrappingKey,
  sealed: Pick<SealedFile, 'wrappedKey' | 'kekId'>,
  aad: string,
): Buffer {
  if (sealed.kekId !== kek.id) throw new Error(`file is wrapped by another KEK (${sealed.kekId})`);
  return open(kek.key, sealed.wrappedKey, kek.id + aad);
}

/** Throws when the KEK, the record binding or any byte does not match. */
export function openFile(kek: WrappingKey, sealed: SealedFile, aad: string): Buffer {
  const fileKey = unwrapFileKey(kek, sealed, aad);
  try {
    return open(fileKey, sealed.body, aad);
  } finally {
    fileKey.fill(0);
  }
}

/** KEK rotation: the same file key, wrapped by `to` instead of `from`; the stored body is unchanged. */
export function rewrapFileKey(
  from: WrappingKey,
  to: WrappingKey,
  sealed: Pick<SealedFile, 'wrappedKey' | 'kekId'>,
  aad: string,
): Pick<SealedFile, 'wrappedKey' | 'kekId'> {
  const fileKey = unwrapFileKey(from, sealed, aad);
  try {
    return { wrappedKey: wrapFileKey(to, fileKey, aad), kekId: to.id };
  } finally {
    fileKey.fill(0);
  }
}
