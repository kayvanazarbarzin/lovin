// Streamed envelope encryption for files too large to hold in memory (meeting recordings, T-543).
// The file key is wrapped exactly as in sealed.ts, so KEK rotation re-wraps both alike
// (`rewrapFileKey`). The body is `iv | ciphertext | tag`: the tag comes last because it is known
// only when the stream ends. Opening checks the tag at the end, so a reader has seen the bytes
// before it: a stream that ends in an error must be treated as unusable.
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  type CipherGCM,
  type DecipherGCM,
} from 'node:crypto';
import { Readable } from 'node:stream';
import { unwrapFileKey, wrapFileKey, type WrappingKey } from './sealed.ts';

const IV = 12;
const TAG = 16;
/** Bytes a sealed stream adds to its plaintext (AES-GCM keeps the length). */
export const SEALED_STREAM_OVERHEAD = IV + TAG;

export interface SealedStream {
  body: Readable;
  wrappedKey: Buffer;
  kekId: string;
}

async function* encrypted(cipher: CipherGCM, iv: Buffer, plaintext: AsyncIterable<Uint8Array>) {
  yield iv;
  for await (const chunk of plaintext) yield cipher.update(chunk);
  const rest = cipher.final();
  if (rest.length > 0) yield rest;
  yield cipher.getAuthTag();
}

export function sealStream(
  kek: WrappingKey,
  plaintext: AsyncIterable<Uint8Array>,
  aad: string,
): SealedStream {
  const fileKey = randomBytes(32);
  try {
    const iv = randomBytes(IV);
    // The cipher keeps its own copy of the key, so ours is wiped right away.
    const cipher = createCipheriv('aes-256-gcm', fileKey, iv);
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const body = Readable.from(encrypted(cipher, iv, plaintext));
    return { body, wrappedKey: wrapFileKey(kek, fileKey, aad), kekId: kek.id };
  } finally {
    fileKey.fill(0);
  }
}

function decipherFor(fileKey: Buffer, iv: Buffer, aad: string): DecipherGCM {
  const decipher = createDecipheriv('aes-256-gcm', fileKey, iv, { authTagLength: TAG });
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  fileKey.fill(0);
  return decipher;
}

async function* decrypted(fileKey: Buffer, body: AsyncIterable<Uint8Array>, aad: string) {
  let decipher: DecipherGCM | null = null;
  let pending = Buffer.alloc(0);
  try {
    for await (const chunk of body) {
      pending = Buffer.concat([pending, chunk]);
      if (!decipher && pending.length >= IV) {
        decipher = decipherFor(fileKey, pending.subarray(0, IV), aad);
        pending = pending.subarray(IV);
      }
      // The last TAG bytes may be the tag: hold them back until the stream ends.
      if (!decipher || pending.length <= TAG) continue;
      yield decipher.update(pending.subarray(0, pending.length - TAG));
      pending = pending.subarray(pending.length - TAG);
    }
    if (!decipher || pending.length !== TAG) throw new Error('sealed stream is truncated');
    decipher.setAuthTag(pending);
    const rest = decipher.final();
    if (rest.length > 0) yield rest;
  } finally {
    fileKey.fill(0);
  }
}

/** The plaintext; the stream errors when the KEK, the record binding or any byte does not match. */
export function openStream(
  kek: WrappingKey,
  sealed: { body: AsyncIterable<Uint8Array>; wrappedKey: Buffer; kekId: string },
  aad: string,
): Readable {
  const fileKey = unwrapFileKey(kek, sealed, aad);
  return Readable.from(decrypted(fileKey, sealed.body, aad));
}
