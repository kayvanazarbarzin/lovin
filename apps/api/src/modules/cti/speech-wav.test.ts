import { describe, expect, it } from 'vitest';
import { speechWav } from './speech-wav.ts';

/** A PCM WAV of `channels` × `seconds` of a sine at `hertz`. */
function wav(input: {
  rate: number;
  channels: number;
  seconds: number;
  hertz: number;
  code?: number;
}) {
  const frames = Math.round(input.rate * input.seconds);
  const data = Buffer.alloc(frames * input.channels * 2);
  for (let frame = 0; frame < frames; frame += 1) {
    const value = Math.round(10_000 * Math.sin((2 * Math.PI * input.hertz * frame) / input.rate));
    for (let channel = 0; channel < input.channels; channel += 1)
      data.writeInt16LE(value, 2 * (frame * input.channels + channel));
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(input.code ?? 1, 20);
  header.writeUInt16LE(input.channels, 22);
  header.writeUInt32LE(input.rate, 24);
  header.writeUInt32LE(input.rate * input.channels * 2, 28);
  header.writeUInt16LE(input.channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function described(out: Buffer) {
  const samples = (out.length - 44) / 2;
  let crossings = 0;
  for (let index = 1; index < samples; index += 1)
    if (out.readInt16LE(44 + 2 * (index - 1)) < 0 !== out.readInt16LE(44 + 2 * index) < 0)
      crossings += 1;
  return {
    rate: out.readUInt32LE(24),
    channels: out.readUInt16LE(22),
    bits: out.readUInt16LE(34),
    samples,
    crossings,
  };
}

describe('speechWav', () => {
  it('turns an 8 kHz stereo telephone recording into 16 kHz mono with the same pitch', () => {
    const out = described(speechWav(wav({ rate: 8000, channels: 2, seconds: 0.5, hertz: 1000 })));
    expect(out).toMatchObject({ rate: 16_000, channels: 1, bits: 16, samples: 8000 });
    expect(Math.abs(out.crossings - 1000)).toBeLessThanOrEqual(2);
  });

  it('averages a 48 kHz recording down to 16 kHz', () => {
    const out = described(speechWav(wav({ rate: 48_000, channels: 1, seconds: 1, hertz: 440 })));
    expect(out).toMatchObject({ rate: 16_000, samples: 16_000 });
    expect(Math.abs(out.crossings - 880)).toBeLessThanOrEqual(2);
  });

  it('refuses anything but PCM16 WAV', () => {
    const muLaw = wav({ rate: 8000, channels: 1, seconds: 0.1, hertz: 1000, code: 7 });
    expect(() => speechWav(muLaw)).toThrow('RECORDING_FORMAT_UNSUPPORTED');
    expect(() => speechWav(Buffer.from('not a wav file at all'))).toThrow(
      'RECORDING_FORMAT_UNSUPPORTED',
    );
    // WAVE_FORMAT_EXTENSIBLE without a PCM sub-format
    const extensible = wav({ rate: 8000, channels: 1, seconds: 0.1, hertz: 1000, code: 0xfffe });
    expect(() => speechWav(extensible)).toThrow('RECORDING_FORMAT_UNSUPPORTED');
  });

  it('refuses a recording longer than four hours before converting it', () => {
    const long = wav({ rate: 1, channels: 1, seconds: 4 * 3600 + 1, hertz: 0 });
    expect(() => speechWav(long)).toThrow('RECORDING_TOO_LONG');
  });
});
