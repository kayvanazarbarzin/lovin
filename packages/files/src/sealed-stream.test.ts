import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { describe, expect, it } from 'vitest';
import { openStream, rewrapFileKey, SEALED_STREAM_OVERHEAD, sealStream } from './index.ts';

const kek = { id: 'file:test', key: randomBytes(32) };
const video = randomBytes(200_003);
const AAD = 'tenant/meet/recording-1';

/** The bytes in uneven pieces, as a network stream delivers them. */
function pieces(bytes: Buffer, sizes = [1, 7, 15, 16, 17, 4096, 65_537]) {
  const parts: Buffer[] = [];
  for (let at = 0, index = 0; at < bytes.length; index += 1) {
    const size = sizes[index % sizes.length] ?? 1;
    parts.push(bytes.subarray(at, at + size));
    at += size;
  }
  return Readable.from(parts);
}

async function sealed(plaintext = video) {
  const result = sealStream(kek, pieces(plaintext), AAD);
  return { ...result, bytes: await buffer(result.body) };
}

describe('sealed streams', () => {
  it('round-trips in uneven pieces and never stores the plaintext', async () => {
    const stored = await sealed();
    expect(stored.bytes.length).toBe(video.length + SEALED_STREAM_OVERHEAD);
    expect(stored.bytes.includes(video.subarray(0, 64))).toBe(false);
    const opened = openStream(kek, { ...stored, body: pieces(stored.bytes) }, AAD);
    expect((await buffer(opened)).equals(video)).toBe(true);
  });

  it('round-trips an empty file', async () => {
    const stored = await sealed(Buffer.alloc(0));
    const opened = openStream(kek, { ...stored, body: pieces(stored.bytes) }, AAD);
    expect((await buffer(opened)).length).toBe(0);
  });

  it('errors on another record binding, a changed byte or a cut-off end', async () => {
    const stored = await sealed();
    expect(() => openStream(kek, { ...stored, body: pieces(stored.bytes) }, 'other')).toThrow();
    const changed = Buffer.from(stored.bytes);
    changed[1000] = (changed[1000] ?? 0) ^ 1;
    await expect(
      buffer(openStream(kek, { ...stored, body: pieces(changed) }, AAD)),
    ).rejects.toThrow();
    const cut = stored.bytes.subarray(0, stored.bytes.length - 5);
    await expect(buffer(openStream(kek, { ...stored, body: pieces(cut) }, AAD))).rejects.toThrow();
  });

  it('never hands out the full length when a byte was changed', async () => {
    const stored = await sealed();
    const changed = Buffer.from(stored.bytes);
    // The last ciphertext byte: everything before it decrypts fine, so only the tag can catch it.
    const last = changed.length - SEALED_STREAM_OVERHEAD + 11;
    changed[last] = (changed[last] ?? 0) ^ 1;
    let received = 0;
    const opened = openStream(kek, { ...stored, body: pieces(changed) }, AAD);
    opened.on('data', (chunk: Buffer) => (received += chunk.length));
    await expect(buffer(opened)).rejects.toThrow();
    expect(received).toBeLessThan(video.length);
  });

  it('opens after the KEK is rotated', async () => {
    const stored = await sealed();
    const next = { id: 'file:next', key: randomBytes(32) };
    const rewrapped = rewrapFileKey(kek, next, stored, AAD);
    const opened = openStream(next, { ...rewrapped, body: pieces(stored.bytes) }, AAD);
    expect((await buffer(opened)).equals(video)).toBe(true);
  });
});
