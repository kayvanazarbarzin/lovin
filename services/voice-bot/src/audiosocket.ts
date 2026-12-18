// Asterisk AudioSocket protocol (ADR-014 §1): TCP frames of kind (1 byte), payload length (2 bytes,
// big-endian) and payload. Asterisk sends the call's UUID first, then 20 ms of signed linear audio
// (8 kHz, 16-bit little-endian, mono) per frame; either side ends the call with a hang-up frame.
import type { Socket } from 'node:net';

export const KIND = { hangup: 0x00, uuid: 0x01, dtmf: 0x03, audio: 0x10, error: 0xff } as const;
export const RATE = 8000;
/** 20 ms of 8 kHz 16-bit audio. */
export const FRAME_BYTES = 320;
export const FRAME_MS = 20;

export interface Frame {
  kind: number;
  payload: Buffer;
}

export function frame(kind: number, payload: Buffer = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(3);
  head[0] = kind;
  head.writeUInt16BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

/** Splits the TCP byte stream into frames; a partial frame waits for the next chunk. */
export function frameReader(onFrame: (frame: Frame) => void) {
  let pending: Buffer = Buffer.alloc(0);
  return (chunk: Buffer) => {
    pending = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length >= 3) {
      const length = pending.readUInt16BE(1);
      if (pending.length < 3 + length) break;
      onFrame({ kind: pending[0] ?? KIND.error, payload: Buffer.from(pending.subarray(3, 3 + length)) });
      pending = pending.subarray(3 + length);
    }
  };
}

export function uuidText(payload: Buffer): string {
  const hex = payload.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

/**
 * The bot dialplan packs the channel's UNIQUEID (`<epoch>.<sequence>`) into the AudioSocket UUID:
 * 10 epoch digits, then the sequence zero-padded to 22. Asterisk finds a channel by its unique id,
 * so the hand-off can redirect the caller without a lookup.
 */
export function uniqueIdOf(uuid: string): string | undefined {
  const digits = uuid.replaceAll('-', '');
  if (!/^\d{32}$/.test(digits)) return undefined;
  return `${digits.slice(0, 10)}.${Number(digits.slice(10))}`;
}

/** Asterisk 20.15 (the voice edge, T-561) ends an AudioSocket call when no frame passes either way
 * for 2 s; 20.9 waits. While the bot says nothing (waiting, thinking, handing off) and the phone sends
 * no RTP (DTX), one 20 ms silence frame a second keeps the call. */
export function keepAlive(socket: Socket, playing: () => boolean, everyMs = 1_000) {
  const silence = frame(KIND.audio, Buffer.alloc(FRAME_BYTES));
  const timer = setInterval(() => {
    if (!playing() && socket.writable) socket.write(silence);
  }, everyMs);
  socket.once('close', () => clearInterval(timer));
}
