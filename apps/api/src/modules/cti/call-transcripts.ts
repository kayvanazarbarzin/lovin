// Call transcripts (T-522, CTI-008, ADR-010 §4–5): one per sealed recording, readable only while
// the recording is (same retention) and only with cti.recording.view on the call's agent scope,
// as recording links are. Every version is redacted before it is stored; a person's correction is
// a new version (If-Match on `version`) that marks the transcript reviewed.
import type { Access } from '@lavin/authz';
import { normalizePersian } from '@lavin/i18n';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { CALL_AGENT_JOINS, callScope } from './call-scope.ts';
import { redactSegments } from './redact.ts';

export const TRANSCRIPTION_FEATURE = 'feature.cti.transcription';
export const RECORDING_VIEW = 'cti.recording.view';
const MAX_SECONDS = 4 * 3600;

type Queryable = Pick<ClientBase, 'query'>;

export const callSegmentsInput = z
  .array(
    z.strictObject({
      start: z.number().min(0).max(MAX_SECONDS),
      end: z.number().min(0).max(MAX_SECONDS),
      text: z.string().trim().min(1).max(1000).transform(normalizePersian),
    }),
  )
  .min(1)
  .max(5000)
  .refine((segments) => segments.every((segment) => segment.end >= segment.start), {
    message: 'end before start',
  })
  .refine(
    (segments) =>
      segments.every((segment, index) => segment.start >= (segments[index - 1]?.start ?? 0)),
    { message: 'segments out of order' },
  );

export interface CallSegment {
  start: number;
  end: number;
  text: string;
  confidence?: number;
}

export type TranscriptStatus = 'queued' | 'running' | 'review' | 'reviewed' | 'failed';

export interface CallTranscriptRow {
  id: string;
  tenant_id: string;
  recording_id: string;
  call_id: string;
  status: TranscriptStatus;
  error: string | null;
  current_version: number;
  version: number;
  ai: Record<string, unknown> | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  created_at: Date;
  updated_at: Date;
  started_at: Date;
  direction: string;
  queue: string | null;
  agent_user_id: string | null;
}

export interface CallTranscriptDetail extends CallTranscriptRow {
  segments: CallSegment[];
  origin: 'stt' | 'person' | null;
  redactions: number;
}

const COLUMNS = `t.id, t.tenant_id, t.recording_id, t.call_id, t.status, t.error, t.current_version,
  t.version::int AS version, t.ai, t.reviewed_by, t.reviewed_at, t.created_at, t.updated_at,
  c.started_at, c.direction, c.queue, c.agent_user_id`;
export const TRANSCRIPT_FROM = `call.transcript t JOIN call.call c ON c.id = t.call_id
  JOIN call.recording r ON r.id = t.recording_id ${CALL_AGENT_JOINS}`;
// Gone with the recording: retention, or a recording past its date the purge has not reached yet.
export const TRANSCRIPT_LIVE = `t.status <> 'deleted' AND r.deleted_at IS NULL AND r.retain_until > now()`;

const scoped = (access: Access, firstParameter: number) =>
  callScope(access, RECORDING_VIEW, firstParameter);

/** A page's position: creation time to the microsecond and id (many rows share one `now()`). */
interface Cursor {
  at: string;
  id: string;
}

export function decodeCursor(cursor: string | undefined): Cursor | null {
  if (!cursor) return null;
  const [at = '', id = ''] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const valid =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(at) && /^[0-9a-f-]{36}$/.test(id);
  return valid ? { at, id } : null;
}

const encodeCursor = (row: { cursor_at: string; id: string }) =>
  Buffer.from(`${row.cursor_at}|${row.id}`, 'utf8').toString('base64url');

/** Newest first; the review queue is `status = review`. `next_cursor` when there may be more. */
export async function listCallTranscripts(
  db: Queryable,
  access: Access,
  input: { status?: TranscriptStatus | undefined; cursor: Cursor | null; limit: number },
) {
  const scope = scoped(access, 5);
  const { rows } = await db.query<CallTranscriptRow & { cursor_at: string }>(
    `SELECT DISTINCT ${COLUMNS},
            to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
       FROM ${TRANSCRIPT_FROM}
      WHERE ${TRANSCRIPT_LIVE} AND ($1::text IS NULL OR t.status = $1)
        AND ($2::timestamptz IS NULL OR (t.created_at, t.id) < ($2::timestamptz, $3::uuid))
        AND ${scope.text}
      ORDER BY t.created_at DESC, t.id DESC LIMIT $4`,
    [
      input.status ?? null,
      input.cursor?.at ?? null,
      input.cursor?.id ?? null,
      input.limit + 1,
      ...scope.values,
    ],
  );
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return { rows: page, next: rows.length > input.limit && last ? encodeCursor(last) : null };
}

/** The transcript with its current version, when the caller may view the call's recording. */
export async function findCallTranscript(
  db: Queryable,
  access: Access,
  input: { id: string; lock?: boolean },
) {
  const scope = scoped(access, 2);
  const { rows } = await db.query<CallTranscriptDetail>(
    `SELECT ${COLUMNS}, v.segments, v.origin, coalesce(v.redactions, 0)::int AS redactions
       FROM ${TRANSCRIPT_FROM}
       LEFT JOIN call.transcript_version v ON v.transcript_id = t.id AND v.number = t.current_version
      WHERE t.id = $1 AND ${TRANSCRIPT_LIVE} AND ${scope.text}
      LIMIT 1 ${input.lock ? 'FOR UPDATE OF t' : ''}`,
    [input.id, ...scope.values],
  );
  const row = rows[0];
  return row ? { ...row, segments: row.segments ?? [] } : undefined;
}

/** Stores redacted `segments` as the next version; returns how many runs were redacted. */
export async function addCallVersion(
  tx: Queryable,
  transcript: Pick<CallTranscriptRow, 'id' | 'tenant_id' | 'current_version'>,
  input: { segments: CallSegment[]; origin: 'stt' | 'person'; userId: string | null },
) {
  const { segments, count } = redactSegments(input.segments);
  const number = transcript.current_version + 1;
  await tx.query(
    `INSERT INTO call.transcript_version (tenant_id, transcript_id, number, segments, origin,
       redactions, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      transcript.tenant_id,
      transcript.id,
      number,
      JSON.stringify(segments),
      input.origin,
      count,
      input.userId,
    ],
  );
  return { number, redactions: count };
}
