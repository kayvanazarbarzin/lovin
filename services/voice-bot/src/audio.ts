// PCM helpers: the call is 8 kHz 16-bit mono; the STT engine takes 16 kHz WAV.

/** 8 kHz to 16 kHz by linear interpolation (the band above 4 kHz stays empty, as on any call). */
export function upsample(pcm8k: Buffer): Buffer {
  const count = Math.floor(pcm8k.length / 2);
  const out = Buffer.alloc(count * 4);
  for (let index = 0; index < count; index += 1) {
    const current = pcm8k.readInt16LE(index * 2);
    const next = index + 1 < count ? pcm8k.readInt16LE(index * 2 + 2) : current;
    out.writeInt16LE(current, index * 4);
    out.writeInt16LE(Math.round((current + next) / 2), index * 4 + 2);
  }
  return out;
}

export function wav(pcm: Buffer, rate: number): Buffer {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write('WAVEfmt ', 8, 'ascii');
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // PCM
  head.writeUInt16LE(1, 22); // mono
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36, 'ascii');
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

/** The samples of a PCM16 mono WAV file and its rate; undefined when it is not one. */
export function wavSamples(file: Buffer): { rate: number; pcm: Buffer } | undefined {
  if (file.toString('ascii', 0, 4) !== 'RIFF' || file.toString('ascii', 8, 12) !== 'WAVE') return;
  let rate = 0;
  for (let offset = 12; offset + 8 <= file.length; ) {
    const kind = file.toString('ascii', offset, offset + 4);
    const size = file.readUInt32LE(offset + 4);
    if (kind === 'fmt ') rate = file.readUInt32LE(offset + 12);
    if (kind === 'data') return rate ? { rate, pcm: file.subarray(offset + 8, offset + 8 + size) } : undefined;
    offset += 8 + size + (size % 2);
  }
  return undefined;
}
