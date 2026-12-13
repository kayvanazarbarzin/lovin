// The worker's call transcription loop (T-522, CTI-008, ADR-010 §3): queues a transcript for every
// sealed recording the tenant's policy allows, then transcribes one call at a time through the AI
// gateway's speech to text. On only with object storage, the KEK (recordings are sealed) and the
// AI gateway.
import { queueCallTranscripts, runCallTranscription, type CallTranscriptionDeps } from '@lavin/api';
import type { Running } from '@lavin/events';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const IDLE_MS = 30_000;

export function callTranscription(
  deps: CallTranscriptionDeps | null,
  health: Health,
): Running | null {
  if (!deps) return null;
  return startLoop({
    step: async () => {
      await queueCallTranscripts(deps.pool);
      return runCallTranscription(deps);
    },
    idleMs: IDLE_MS,
    report: health.reporter('call-transcription'),
  });
}
