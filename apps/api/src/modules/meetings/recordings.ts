// Meeting recordings in a caller's scope (T-543): a recording follows its meeting's team, business
// unit and organiser for `meeting.recording.view`. Removed recordings (retention) and recordings
// past `retain_until` but not yet removed are never listed or served.
import type { Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import { cursorAt, encodeCursor, type TimeCursor } from '../../time-cursor.ts';
import { meetingScope, RECORDING_VIEW } from './meetings.ts';

export interface RecordingRow {
  id: string;
  tenant_id: string;
  meeting_id: string;
  meeting_title: string;
  locator: string;
  size_bytes: string;
  kek_id: string;
  wrapped_dek: Buffer;
  recorded_at: Date;
  retain_until: Date;
}

const COLUMNS = `r.id, r.tenant_id, r.meeting_id, m.title AS meeting_title, r.locator, r.size_bytes,
  r.kek_id, r.wrapped_dek, r.recorded_at, r.retain_until`;
const LIVE = 'r.deleted_at IS NULL AND r.retain_until > now()';

/** Newest first, optionally of one meeting; `next` when there may be more. */
export async function listRecordings(
  db: Queryable,
  access: Access,
  input: { meetingId?: string | undefined; cursor: TimeCursor | null; limit: number },
) {
  const scope = meetingScope(access, RECORDING_VIEW, 6);
  const { rows } = await db.query<RecordingRow & { cursor_at: string }>(
    `SELECT ${COLUMNS},
            ${cursorAt('r.recorded_at')}
       FROM meet.recording r JOIN meet.meeting m ON m.id = r.meeting_id
      WHERE r.tenant_id = $1 AND ${LIVE} AND ($2::uuid IS NULL OR r.meeting_id = $2)
        AND ($3::timestamptz IS NULL OR (r.recorded_at, r.id) < ($3::timestamptz, $4::uuid))
        AND ${scope.text}
      ORDER BY r.recorded_at DESC, r.id DESC LIMIT $5`,
    [
      access.tenantId,
      input.meetingId ?? null,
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

/** The recording when its meeting is in the caller's view scope and it is still kept. */
export async function findRecording(db: Queryable, access: Access, id: string) {
  const scope = meetingScope(access, RECORDING_VIEW, 3);
  const { rows } = await db.query<RecordingRow>(
    `SELECT ${COLUMNS} FROM meet.recording r JOIN meet.meeting m ON m.id = r.meeting_id
      WHERE r.id = $1 AND r.tenant_id = $2 AND ${LIVE} AND ${scope.text}`,
    [id, access.tenantId, ...scope.values],
  );
  return rows[0];
}
