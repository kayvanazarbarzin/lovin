import { describe, expect, it } from 'vitest';
import { isSpeechWav, readWavHeader } from './wav.ts';

function chunk(kind: string, body: Buffer) {
  const header = Buffer.alloc(8);
  header.write(kind, 0, 'latin1');
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body, Buffer.alloc(body.length % 2)]);
}

function fmt(format: number, channels: number, sampleRate: number, bits: number) {
  const body = Buffer.alloc(16);
  body.writeUInt16LE(format, 0);
  body.writeUInt16LE(channels, 2);
  body.writeUInt32LE(sampleRate, 4);
  body.writeUInt32LE((sampleRate * channels * bits) / 8, 8);
  body.writeUInt16LE((channels * bits) / 8, 12);
  body.writeUInt16LE(bits, 14);
  return chunk('fmt ', body);
}

const riff = (...chunks: Buffer[]) => {
  const body = Buffer.concat([Buffer.from('WAVE', 'latin1'), ...chunks]);
  return Buffer.concat([chunk('RIFF', body).subarray(0, 8), body]);
};

describe('readWavHeader', () => {
  it('reads PCM16 mono 16 kHz and where the samples start', () => {
    const wav = readWavHeader(riff(fmt(1, 1, 16_000, 16), chunk('data', Buffer.alloc(320))));
    expect(wav).toEqual({ format: 1, channels: 1, sampleRate: 16_000, bits: 16, dataOffset: 44 });
    expect(wav && isSpeechWav(wav)).toBe(true);
  });

  it('skips chunks between fmt and data (LIST, odd sizes padded)', () => {
    const list = chunk('LIST', Buffer.from('INFOabc', 'latin1'));
    const wav = readWavHeader(riff(fmt(1, 1, 16_000, 16), list, chunk('data', Buffer.alloc(2))));
    expect(wav?.dataOffset).toBe(44 + list.length);
  });

  it('marks stereo, 8 kHz and float audio as not speech-ready', () => {
    for (const format of [fmt(1, 2, 16_000, 16), fmt(1, 1, 8_000, 16), fmt(3, 1, 16_000, 32)]) {
      const wav = readWavHeader(riff(format, chunk('data', Buffer.alloc(4))));
      expect(wav && isSpeechWav(wav)).toBe(false);
    }
  });

  it('refuses what is not a whole WAV header', () => {
    expect(readWavHeader(Buffer.from('not a wav file at all', 'latin1'))).toBeUndefined();
    expect(readWavHeader(riff(chunk('data', Buffer.alloc(4))))).toBeUndefined();
    expect(readWavHeader(riff(fmt(1, 1, 16_000, 16)))).toBeUndefined();
  });
});
