// Call recordings as the AI gateway's speech-to-text input (T-522, ADR-010): the PBX writes PCM16
// WAV at 8 kHz (MixMonitor `.wav`); the gateway takes PCM16 mono at 16 kHz only. Channels are
// averaged; a lower rate is interpolated linearly (telephone audio has nothing above 4 kHz to
// lose), a higher one is averaged over each output sample's window. Anything but PCM16 is refused,
// and so is a recording longer than four hours.
const TARGET_RATE = 16_000;
const PCM = 1;
const EXTENSIBLE = 0xfffe;
const UNSUPPORTED = 'RECORDING_FORMAT_UNSUPPORTED';
/** As long as a transcript may be; also bounds the memory a conversion takes. */
const MAX_SECONDS = 4 * 3600;

interface Format {
  code: number;
  channels: number;
  rate: number;
  bits: number;
  /** The sub-format of WAVE_FORMAT_EXTENSIBLE (PCM = 1), else 0. */
  sub: number;
}

/** Every channel averaged, read from the file as needed (no copy of the whole call). */
interface Mono {
  rate: number;
  frames: number;
  at: (frame: number) => number;
}

function readFormat(wav: Buffer, body: number, size: number): Format {
  if (size < 16 || body + size > wav.length) throw new Error(UNSUPPORTED);
  return {
    code: wav.readUInt16LE(body),
    channels: wav.readUInt16LE(body + 2),
    rate: wav.readUInt32LE(body + 4),
    bits: wav.readUInt16LE(body + 14),
    sub: size >= 40 ? wav.readUInt16LE(body + 24) : 0,
  };
}

const isPcm16 = (format: Format) =>
  format.bits === 16 &&
  (format.code === PCM || (format.code === EXTENSIBLE && format.sub === PCM)) &&
  format.channels >= 1 &&
  format.rate >= 1;

function monoOf(wav: Buffer, data: { body: number; end: number }, format: Format): Mono {
  const { channels, rate } = format;
  const frames = Math.floor((data.end - data.body) / (2 * channels));
  if (frames / rate > MAX_SECONDS) throw new Error('RECORDING_TOO_LONG');
  const at = (frame: number) => {
    let sum = 0;
    for (let channel = 0; channel < channels; channel += 1)
      sum += wav.readInt16LE(data.body + 2 * (frame * channels + channel));
    return sum / channels;
  };
  return { rate, frames, at };
}

function readMono(wav: Buffer): Mono {
  if (wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE')
    throw new Error(UNSUPPORTED);
  let format: Format | null = null;
  for (let at = 12; at + 8 <= wav.length;) {
    const [id, size, body] = [wav.toString('latin1', at, at + 4), wav.readUInt32LE(at + 4), at + 8];
    if (id === 'fmt ') format = readFormat(wav, body, size);
    if (id === 'data') {
      if (!format || !isPcm16(format)) throw new Error(UNSUPPORTED);
      // A file the PBX has not closed has no data size yet: the rest of the file is the data.
      const end = size > 0 && body + size <= wav.length ? body + size : wav.length;
      return monoOf(wav, { body, end }, format);
    }
    at = body + size + (size % 2);
  }
  throw new Error(UNSUPPORTED);
}

function sampleAt(mono: Mono, position: number, step: number) {
  if (step > 1) {
    const [from, to] = [Math.floor(position), Math.min(mono.frames, Math.floor(position + step))];
    let sum = 0;
    for (let index = from; index < to; index += 1) sum += mono.at(index);
    return sum / Math.max(1, to - from);
  }
  const index = Math.floor(position);
  const fraction = position - index;
  const next = index + 1 < mono.frames ? index + 1 : index;
  return mono.at(index) * (1 - fraction) + mono.at(next) * fraction;
}

/** A PCM16 WAV recording as PCM16 mono 16 kHz WAV. */
export function speechWav(recording: Buffer): Buffer {
  const mono = readMono(recording);
  const step = mono.rate / TARGET_RATE;
  const length = Math.floor(mono.frames / step);
  const out = Buffer.alloc(44 + 2 * length);
  for (let index = 0; index < length; index += 1) {
    const value = Math.round(sampleAt(mono, index * step, step));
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
