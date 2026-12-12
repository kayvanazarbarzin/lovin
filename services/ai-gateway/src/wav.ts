// WAV header of a transcription request (T-517): the STT runner takes PCM16, mono, 16 kHz only;
// other audio is converted before (media worker, ADR-010 §2).
export interface WavFormat {
  /** 1 = integer PCM. */
  format: number;
  channels: number;
  sampleRate: number;
  bits: number;
  /** Byte offset of the first sample. */
  dataOffset: number;
}

/** Bytes of speech audio per millisecond (16 kHz × 2 bytes). */
export const SPEECH_BYTES_PER_MS = 32;

/** The format and where the samples start, read from the file's first bytes; undefined if it is
 * not a RIFF/WAVE file or its `data` chunk is not within `head`. */
export function readWavHeader(head: Buffer): WavFormat | undefined {
  if (head.length < 12) return undefined;
  if (head.toString('latin1', 0, 4) !== 'RIFF' || head.toString('latin1', 8, 12) !== 'WAVE')
    return undefined;
  let format: Omit<WavFormat, 'dataOffset'> | undefined;
  for (let offset = 12; offset + 8 <= head.length;) {
    const kind = head.toString('latin1', offset, offset + 4);
    const size = head.readUInt32LE(offset + 4);
    if (kind === 'fmt ' && offset + 24 <= head.length) {
      format = {
        format: head.readUInt16LE(offset + 8),
        channels: head.readUInt16LE(offset + 10),
        sampleRate: head.readUInt32LE(offset + 12),
        bits: head.readUInt16LE(offset + 22),
      };
    }
    if (kind === 'data') return format ? { ...format, dataOffset: offset + 8 } : undefined;
    offset += 8 + size + (size % 2);
  }
  return undefined;
}

export const isSpeechWav = (wav: WavFormat) =>
  wav.format === 1 && wav.channels === 1 && wav.sampleRate === 16_000 && wav.bits === 16;
