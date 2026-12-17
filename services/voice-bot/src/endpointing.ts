// Endpointing (ADR-014 §2): a caller turn ends after 400 ms of silence that follows at least 200 ms
// of speech, or 400 ms with no frame at all (T-558: a phone in DTX stops RTP). A 20 ms frame is
// speech when its RMS level passes a fixed threshold: enough for the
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

export interface Endpointer {
  /** Feed it every caller frame with its arrival time (ms). */
  push(pcm: Buffer, at: number): void;
  /** Drops the pending gap timer (the call ended). */
  stop(): void;
}

/** Reports speech and finished turns. A turn also ends when no frame arrives for `silenceMs` after
 * speech: a phone that stops sending RTP in silence (DTX) sends no quiet frames to count. */
export function endpointer(options: EndpointOptions, handlers: EndpointHandlers): Endpointer {
  const threshold = options.threshold ?? 500;
  const minSpeechMs = options.minSpeechMs ?? 200;
  const silenceMs = options.silenceMs ?? 400;
  const maxTurnMs = options.maxTurnMs ?? 15_000;
  const turn = { frames: [] as Buffer[], speechMs: 0, quietMs: 0, speechEndedAt: 0 };
  let gap: NodeJS.Timeout | undefined;
  const finish = () => {
    clearTimeout(gap);
    if (turn.speechMs >= minSpeechMs) handlers.onTurn(Buffer.concat(turn.frames), turn.speechEndedAt);
    Object.assign(turn, { frames: [], speechMs: 0, quietMs: 0 });
  };
  const push = (pcm: Buffer, at: number) => {
    const voiced = rms(pcm) > threshold;
    if (turn.speechMs === 0 && !voiced) {
      turn.frames = [...turn.frames.slice(-(PRE_ROLL_FRAMES - 1)), pcm];
      return;
    }
    turn.frames.push(pcm);
    if (voiced) {
      turn.speechMs += FRAME_MS;
      turn.quietMs = 0;
      turn.speechEndedAt = at + FRAME_MS;
      if (turn.speechMs === minSpeechMs) handlers.onSpeech();
    } else turn.quietMs += FRAME_MS;
    if (turn.quietMs >= silenceMs || turn.frames.length * FRAME_MS >= maxTurnMs) return finish();
    clearTimeout(gap);
    gap = setTimeout(finish, silenceMs);
  };
  return { push, stop: () => clearTimeout(gap) };
}
