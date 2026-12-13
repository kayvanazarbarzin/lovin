// How long a call recording is kept (T-218, ADR-005 §CTI 6). Owner default: 180 days, changeable by
// the tenant admin; the value applies to recordings collected after the change.
import { z } from 'zod';

export const RECORDING_RETENTION_KEY = 'cti.recording_retention_days';
export const RECORDING_RETENTION_DEFAULT = 180;
export const recordingRetentionSchema = z.int().min(1).max(3650);

// Which recorded calls are transcribed while `feature.cti.transcription` is on (T-522, CTI-008):
// every one, or only calls of the named PBX queues.
export const TRANSCRIPTION_QUEUES_KEY = 'cti.transcription_queues';
export const TRANSCRIPTION_QUEUES_DEFAULT = { mode: 'all' } as const;
export const transcriptionQueuesSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('all') }),
  z.strictObject({
    mode: z.literal('queues'),
    queues: z
      .array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/))
      .min(1)
      .max(200),
  }),
]);
