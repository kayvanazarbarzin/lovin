// Raw-body upload helpers shared by card attachments, knowledge documents and content assets.
import type { Readable } from 'node:stream';

/** Reads at most `max` bytes; null when the body is larger (the rest is not read). */
export async function readLimited(stream: Readable, max: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > max) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** Display name only: no path parts or control characters. */
export function cleanName(name: string) {
  const base = name.split(/[\\/]/).pop() ?? '';
  return base.replace(/\p{Cc}/gu, '').trim() || 'file';
}
