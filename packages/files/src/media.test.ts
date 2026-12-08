import { describe, expect, it } from 'vitest';
import { detectFileType, FILE_TYPE_NAMES, pixelSize } from './index.ts';

function png(width: number, height: number) {
  const body = Buffer.alloc(33);
  Buffer.from('\x89PNG\r\n\x1a\n', 'latin1').copy(body);
  body.write('IHDR', 12, 'latin1');
  body.writeUInt32BE(width, 16);
  body.writeUInt32BE(height, 20);
  return body;
}

function jpeg(width: number, height: number) {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]);
  const sof = Buffer.alloc(11);
  sof.set([0xff, 0xc0, 0x00, 0x09, 0x08]);
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof]);
}

function webpExtended(width: number, height: number) {
  const body = Buffer.alloc(30);
  body.write('RIFF', 0, 'latin1');
  body.write('WEBPVP8X', 8, 'latin1');
  body.writeUIntLE(width - 1, 24, 3);
  body.writeUIntLE(height - 1, 27, 3);
  return body;
}

/** ftyp + an audio tkhd (0×0) + a video tkhd, version 0. */
function mp4(width: number, height: number) {
  const ftyp = Buffer.from('\x00\x00\x00\x10ftypisom\x00\x00\x02\x00', 'latin1');
  const track = (w: number, h: number) => {
    const box = Buffer.alloc(92);
    box.writeUInt32BE(92, 0);
    box.write('tkhd', 4, 'latin1');
    box.writeUInt32BE(w * 65536, 84);
    box.writeUInt32BE(h * 65536, 88);
    return box;
  };
  return Buffer.concat([ftyp, track(0, 0), track(width, height)]);
}

describe('pixelSize', () => {
  it('reads image and video dimensions from the file header', () => {
    expect(pixelSize(png(1080, 1920), 'png')).toEqual({ width: 1080, height: 1920 });
    expect(pixelSize(jpeg(1200, 628), 'jpeg')).toEqual({ width: 1200, height: 628 });
    expect(pixelSize(webpExtended(1080, 1080), 'webp')).toEqual({ width: 1080, height: 1080 });
    expect(pixelSize(mp4(1920, 1080), 'mp4')).toEqual({ width: 1920, height: 1080 });
    const gif = Buffer.from('GIF89a\x40\x01\xf0\x00', 'latin1');
    expect(pixelSize(gif, 'gif')).toEqual({ width: 320, height: 240 });
  });

  it('gives null for types without a size and for broken headers', () => {
    expect(pixelSize(Buffer.from('%PDF-1.7'), 'pdf')).toBeNull();
    expect(pixelSize(Buffer.from([0xff, 0xd8, 0x00]), 'jpeg')).toBeNull();
    expect(pixelSize(png(0, 10), 'png')).toBeNull();
  });
});

describe('media and font types', () => {
  it('match their signatures and keep audio MP4 apart from video', () => {
    expect(detectFileType(mp4(16, 9), 'video/mp4', FILE_TYPE_NAMES)).toBe('mp4');
    const m4a = Buffer.from('\x00\x00\x00\x10ftypM4A \x00\x00\x00\x00', 'latin1');
    expect(detectFileType(m4a, 'audio/mp4', FILE_TYPE_NAMES)).toBe('m4a');
    expect(detectFileType(m4a, 'video/mp4', FILE_TYPE_NAMES)).toBeNull();
    const webm = Buffer.from('\x1a\x45\xdf\xa3\x9f\x42\x82\x84webm', 'latin1');
    expect(detectFileType(webm, 'audio/webm', FILE_TYPE_NAMES)).toBe('weba');
    expect(detectFileType(Buffer.from('OggS\x00'), 'audio/ogg', FILE_TYPE_NAMES)).toBe('ogg');
    expect(detectFileType(Buffer.from('ID3\x04'), 'audio/mpeg', FILE_TYPE_NAMES)).toBe('mp3');
    expect(detectFileType(Buffer.from('wOF2\x00'), 'font/woff2', FILE_TYPE_NAMES)).toBe('woff2');
    expect(detectFileType(Buffer.from('OTTO\x00'), 'font/otf', FILE_TYPE_NAMES)).toBe('otf');
    expect(detectFileType(Buffer.from('MZ\x90'), 'font/ttf', FILE_TYPE_NAMES)).toBeNull();
  });
});
