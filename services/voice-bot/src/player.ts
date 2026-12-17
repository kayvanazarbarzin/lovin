// Plays the bot's audio to the call at real-time pace (one 20 ms frame per tick, kept on schedule),
// so Asterisk never has to buffer; `stop` drops what is queued when the caller talks over it.
import type { Socket } from 'node:net';
import { FRAME_BYTES, FRAME_MS, frame, KIND } from './audiosocket.ts';

export interface Player {
  play(pcm: Buffer): void;
  stop(): void;
  playing(): boolean;
  /** Resolves when the queue is empty. */
  idle(): Promise<void>;
  /** When the first frame of the current reply went out (performance.now()), else undefined. */
  firstFrameAt(): number | undefined;
  /** Forget `firstFrameAt` before a new reply. */
  mark(): void;
}

/** 20 ms frames; the last one padded with silence. */
function frames(pcm: Buffer): Buffer[] {
  const result: Buffer[] = [];
  for (let offset = 0; offset < pcm.length; offset += FRAME_BYTES) {
    const part = pcm.subarray(offset, offset + FRAME_BYTES);
    result.push(part.length === FRAME_BYTES ? part : Buffer.concat([part, Buffer.alloc(FRAME_BYTES - part.length)]));
  }
  return result;
}

export function player(socket: Socket): Player {
  let queue: Buffer[] = [];
  let timer: NodeJS.Timeout | undefined;
  let next = 0;
  let firstAt: number | undefined;
  let waiters: (() => void)[] = [];
  const settle = () => {
    for (const resolve of waiters) resolve();
    waiters = [];
  };
  const tick = () => {
    const pcm = queue.shift();
    if (!pcm || socket.destroyed) {
      timer = undefined;
      settle();
      return;
    }
    socket.write(frame(KIND.audio, pcm));
    firstAt ??= performance.now();
    next += FRAME_MS;
    timer = setTimeout(tick, Math.max(0, next - performance.now()));
  };
  return {
    play(pcm) {
      queue.push(...frames(pcm));
      if (timer) return;
      next = performance.now();
      tick();
    },
    stop() {
      queue = [];
    },
    playing: () => timer !== undefined,
    idle: () => (timer ? new Promise((resolve) => waiters.push(resolve)) : Promise.resolve()),
    firstFrameAt: () => firstAt,
    mark() {
      firstAt = undefined;
    },
  };
}
