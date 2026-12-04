// Envelope encryption for stored files that must stay unreadable in the object store (call
// recordings, T-218): each file gets its own random 256-bit key (AES-256-GCM); that key is stored
// wrapped by the KEK. `aad` binds a sealed file and its wrapped key to one record.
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
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, IV));
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(sealed.subarray(IV, IV + TAG));
  return Buffer.concat([decipher.update(sealed.subarray(IV + TAG)), decipher.final()]);
}

export function sealFile(kek: WrappingKey, plaintext: Buffer, aad: string): SealedFile {
  const fileKey = randomBytes(32);
  try {
    return {
      body: seal(fileKey, plaintext, aad),
      wrappedKey: seal(kek.key, fileKey, kek.id + aad),
      kekId: kek.id,
    };
  } finally {
    fileKey.fill(0);
  }
}

/** Throws when the KEK, the record binding or any byte does not match. */
export function openFile(kek: WrappingKey, sealed: SealedFile, aad: string): Buffer {
  if (sealed.kekId !== kek.id) throw new Error(`file is wrapped by another KEK (${sealed.kekId})`);
  const fileKey = open(kek.key, sealed.wrappedKey, kek.id + aad);
  try {
    return open(fileKey, sealed.body, aad);
  } finally {
    fileKey.fill(0);
  }
}
