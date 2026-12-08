// Pixel size read from the file's own header (T-314 asset aspect ratio): PNG, JPEG, WebP, GIF and
// MP4 (first video track's `tkhd`). Anything else, or a header that does not parse, gives null.
import type { FileType } from './types.ts';

export interface PixelSize {
  width: number;
  height: number;
}

const size = (width: number, height: number): PixelSize | null =>
  width > 0 && height > 0 ? { width, height } : null;

function png(body: Buffer) {
  return body.length >= 24 ? size(body.readUInt32BE(16), body.readUInt32BE(20)) : null;
}

function gif(body: Buffer) {
  return body.length >= 10 ? size(body.readUInt16LE(6), body.readUInt16LE(8)) : null;
}

/** Walks the JPEG markers to the first start-of-frame (SOF0–SOF15 except DHT/JPG/DAC). */
function jpeg(body: Buffer) {
  let offset = 2;
  while (offset + 9 < body.length) {
    if (body[offset] !== 0xff) return null;
    const marker = body[offset + 1] ?? 0;
    const length = body.readUInt16BE(offset + 2);
    const frame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (frame) return size(body.readUInt16BE(offset + 7), body.readUInt16BE(offset + 5));
    offset += 2 + length;
  }
  return null;
}

function webp(body: Buffer) {
  const chunk = body.subarray(12, 16).toString('latin1');
  if (chunk === 'VP8 ' && body.length >= 30)
    return size(body.readUInt16LE(26) & 0x3fff, body.readUInt16LE(28) & 0x3fff);
  if (chunk === 'VP8L' && body.length >= 25) {
    const bits = body.readUInt32LE(21);
    return size((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
  }
  if (chunk === 'VP8X' && body.length >= 30)
    return size(body.readUIntLE(24, 3) + 1, body.readUIntLE(27, 3) + 1);
  return null;
}

/** Track header boxes: width/height are 16.16 fixed point at the end; audio tracks have 0×0. */
function mp4(body: Buffer) {
  let from = 0;
  for (;;) {
    const at = body.indexOf('tkhd', from, 'latin1');
    if (at < 0) return null;
    const version = body[at + 4];
    const end = at + 4 + (version === 1 ? 88 : 76);
    if (end + 8 <= body.length) {
      const found = size(body.readUInt32BE(end) >>> 16, body.readUInt32BE(end + 4) >>> 16);
      if (found) return found;
    }
    from = at + 4;
  }
}

const READERS: Partial<Record<FileType, (body: Buffer) => PixelSize | null>> = {
  png,
  jpeg,
  webp,
  gif,
  mp4,
};

export function pixelSize(body: Buffer, type: FileType): PixelSize | null {
  try {
    return READERS[type]?.(body) ?? null;
  } catch {
    return null;
  }
}
