// Transcripts in the studio (T-518, CNT-011): the API's shapes, the editor's checks (the API's
// rules: text of 1–1000 characters, no end before its start, segments ordered by start) and the
// writing direction of a transcript's language.
export type Origin = 'stt' | 'person' | 'ai';
export const LANGUAGES = ['fa', 'en', 'ar', 'tr'] as const;
export type Language = (typeof LANGUAGES)[number];
const TEXT_MAX = 1000;

export interface Segment {
  start: number;
  end: number;
  text: string;
  confidence?: number;
}

export interface TranscriptSummary {
  id: string;
  asset_id: string;
  language: string;
  source_id: string | null;
  media_job_id: string | null;
  current_version: number;
  version: number;
  origin: Origin;
  reviewed: boolean;
  segment_count: number;
  created_at: string;
  updated_at: string;
}

export interface Transcript extends TranscriptSummary {
  segments: Segment[];
}

export interface MediaJob {
  id: string;
  kind: string;
  status: 'queued' | 'running' | 'done' | 'failed';
}

export const directionOf = (language: string) =>
  language === 'fa' || language === 'ar' ? 'rtl' : 'ltr';

/** Whether the API will take these segments as a version. */
export function segmentsValid(segments: Segment[]) {
  return (
    segments.length > 0 &&
    segments.every((segment, index) => {
      const text = segment.text.trim();
      const timed = Number.isFinite(segment.start) && Number.isFinite(segment.end);
      const ordered = index === 0 || segment.start >= (segments[index - 1]?.start ?? 0);
      return (
        text.length > 0 &&
        text.length <= TEXT_MAX &&
        timed &&
        segment.start >= 0 &&
        segment.end >= segment.start &&
        ordered
      );
    })
  );
}

/** What a save sends: times and text only (a person's version carries no machine confidence). */
export const savedSegments = (segments: Segment[]) =>
  segments.map(({ start, end, text }) => ({ start, end, text: text.trim() }));

/** A three-second segment after the last one. */
export function appendSegment(segments: Segment[]): Segment[] {
  const last = segments.at(-1)?.end ?? 0;
  return [...segments, { start: last, end: last + 3, text: '' }];
}

/** Seconds as `m:ss.s` for reading (inputs keep plain seconds). */
export function clock(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const rest = (seconds - minutes * 60).toFixed(1).padStart(4, '0');
  return `${minutes}:${rest}`;
}
