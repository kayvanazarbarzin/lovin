// Call recordings as the AI gateway's speech-to-text input (T-522, ADR-010): the PBX writes PCM16
// WAV at 8 kHz (MixMonitor `.wav`); the gateway takes PCM16 mono at 16 kHz only. Channels are
// averaged; a lower rate is interpolated linearly (telephone audio has nothing above 4 kHz to
// lose), a higher one is averaged over each output sample's window. Anything but PCM16 is refused.
const TARGET_RATE = 16_000;
const PCM = 1;
const EXTENSIBLE = 0xfffe;
const UNSUPPORTED = 'RECORDING_FORMAT_UNSUPPORTED';

interface Format {
  code: number;
  channels: number;
  rate: number;
  bits: number;
}

function readFormat(wav: Buffer, body: number): Format {
  return {
    code: wav.readUInt16LE(body),
    channels: wav.readUInt16LE(body + 2),
    rate: wav.readUInt32LE(body + 4),
    bits: wav.readUInt16LE(body + 14),
  };
}

/** The data chunk's frames with their channels averaged. */
function averaged(wav: Buffer, data: { body: number; end: number }, channels: number) {
  const frames = Math.floor((data.end - data.body) / (2 * channels));
  const samples = new Float64Array(frames);
  for (let frame = 0; frame < frames; frame += 1) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel += 1)
      sum += wav.readInt16LE(data.body + 2 * (frame * channels + channel));
    samples[frame] = sum / channels;
  }
  return samples;
}

/** Samples of every channel averaged, with the format's rate. */
function readMono(wav: Buffer): { rate: number; samples: Float64Array } {
  if (wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE')
    throw new Error(UNSUPPORTED);
  let format: Format | null = null;
  for (let at = 12; at + 8 <= wav.length;) {
    const [id, size, body] = [wav.toString('latin1', at, at + 4), wav.readUInt32LE(at + 4), at + 8];
    if (id === 'fmt ' && size >= 16) format = readFormat(wav, body);
    if (id === 'data') {
      const pcm = format && [PCM, EXTENSIBLE].includes(format.code) && format.bits === 16;
      if (!format || !pcm || format.channels < 1 || format.rate < 1) throw new Error(UNSUPPORTED);
      // A file the PBX has not closed has no data size yet: the rest of the file is the data.
      const end = size > 0 && body + size <= wav.length ? body + size : wav.length;
      return { rate: format.rate, samples: averaged(wav, { body, end }, format.channels) };
    }
    at = body + size + (size % 2);
  }
  throw new Error(UNSUPPORTED);
}

function sampleAt(input: Float64Array, position: number, step: number) {
  if (step > 1) {
    const [from, to] = [Math.floor(position), Math.min(input.length, Math.floor(position + step))];
    let sum = 0;
    for (let index = from; index < to; index += 1) sum += input[index] ?? 0;
    return sum / Math.max(1, to - from);
  }
  const index = Math.floor(position);
  const fraction = position - index;
  return (input[index] ?? 0) * (1 - fraction) + (input[index + 1] ?? input[index] ?? 0) * fraction;
}

/** A PCM16 WAV recording as PCM16 mono 16 kHz WAV. */
export function speechWav(recording: Buffer): Buffer {
  const { rate, samples } = readMono(recording);
  const step = rate / TARGET_RATE;
  const length = Math.floor(samples.length / step);
  const out = Buffer.alloc(44 + 2 * length);
  for (let index = 0; index < length; index += 1) {
    const value = Math.round(sampleAt(samples, index * step, step));
    out.writeInt16LE(Math.max(-32768, Math.min(32767, value)), 44 + 2 * index);
  }
  out.write('RIFF', 0, 'latin1');
  out.writeUInt32LE(36 + 2 * length, 4);
  out.write('WAVEfmt ', 8, 'latin1');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(PCM, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(TARGET_RATE, 24);
  out.writeUInt32LE(TARGET_RATE * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'latin1');
  out.writeUInt32LE(2 * length, 40);
  return out;
}
