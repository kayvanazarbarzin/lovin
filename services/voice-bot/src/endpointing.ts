// Endpointing (ADR-014 §2): a caller turn ends after 400 ms of silence that follows at least 200 ms
// of speech. A 20 ms frame is speech when its RMS level passes a fixed threshold: enough for the
// test line; a real line needs an adaptive noise floor or a VAD model (follow-up).
import { FRAME_MS } from './audiosocket.ts';

export interface EndpointOptions {
  /** RMS level (0…32767) above which a frame is speech. */
  threshold?: number;
  minSpeechMs?: number;
  silenceMs?: number;
  /** A turn is cut here even without a pause. */
  maxTurnMs?: number;
}

export interface EndpointHandlers {
  /** The caller has spoken for `minSpeechMs`: the moment to stop the bot's playback (barge-in). */
  onSpeech(): void;
  /** The turn's audio (with 200 ms before the first speech frame) and when its speech ended. */
  onTurn(pcm: Buffer, speechEndedAt: number): void;
}

const PRE_ROLL_FRAMES = 10;

export function rms(pcm: Buffer): number {
  let sum = 0;
  const count = Math.floor(pcm.length / 2);
  for (let index = 0; index < count; index += 1) sum += pcm.readInt16LE(index * 2) ** 2;
  return count === 0 ? 0 : Math.sqrt(sum / count);
}

/** Feed it every caller frame with its arrival time (ms); it reports speech and finished turns. */
export function endpointer(options: EndpointOptions, handlers: EndpointHandlers) {
  const threshold = options.threshold ?? 500;
  const minSpeechMs = options.minSpeechMs ?? 200;
  const silenceMs = options.silenceMs ?? 400;
  const maxTurnMs = options.maxTurnMs ?? 15_000;
  let frames: Buffer[] = [];
  let speechMs = 0;
  let quietMs = 0;
  let speechEndedAt = 0;
  return (pcm: Buffer, at: number) => {
    const voiced = rms(pcm) > threshold;
    if (speechMs === 0 && !voiced) {
      frames = [...frames.slice(-(PRE_ROLL_FRAMES - 1)), pcm];
      return;
    }
    frames.push(pcm);
    if (voiced) {
      speechMs += FRAME_MS;
      quietMs = 0;
      speechEndedAt = at + FRAME_MS;
      if (speechMs === minSpeechMs) handlers.onSpeech();
    } else quietMs += FRAME_MS;
    const tooLong = frames.length * FRAME_MS >= maxTurnMs;
    if (quietMs < silenceMs && !tooLong) return;
    if (speechMs >= minSpeechMs) handlers.onTurn(Buffer.concat(frames), speechEndedAt);
    frames = [];
    speechMs = 0;
    quietMs = 0;
  };
}
