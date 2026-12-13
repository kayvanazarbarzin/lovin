// Call transcripts (T-522, CTI-008): the API's shapes for the review queue. The text is stored
// redacted (numbers of 7+ digits → [#], e-mail addresses → [@]); a correction is redacted again.
import type { Segment } from '../content/transcript-model.ts';

export const CALL_TRANSCRIPT_STATUSES = [
  'review',
  'reviewed',
  'queued',
  'running',
  'failed',
] as const;
export type CallTranscriptStatus = (typeof CALL_TRANSCRIPT_STATUSES)[number];

export interface CallTranscriptSummary {
  id: string;
  recording_id: string;
  call_id: string;
  status: CallTranscriptStatus;
  error: string | null;
  current_version: number;
  version: number;
  model_version: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
  call: {
    started_at: string;
    direction: string;
    queue: string | null;
    agent_user_id: string | null;
  };
}

export interface CallTranscript extends CallTranscriptSummary {
  segments: Segment[];
  origin: 'stt' | 'person' | null;
  redactions: number;
}

/** The queue page's filter: transcripts waiting for review unless another status is asked for. */
export function statusFilter(value: string | undefined): CallTranscriptStatus | 'all' {
  if (value === 'all') return 'all';
  return CALL_TRANSCRIPT_STATUSES.find((status) => status === value) ?? 'review';
}

/** Whether a person can correct the text now (the API answers TRANSCRIPT_NOT_READY otherwise). */
export const reviewable = (status: CallTranscriptStatus) =>
  status === 'review' || status === 'reviewed';
