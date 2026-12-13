// Paging cursor for lists ordered by a timestamp and id, newest first (call transcripts, meeting
// recordings): `cursorAt(column)` selects the time to the microsecond (many rows share one
// `now()`), and the cursor is that time and the id, base64url.
export interface TimeCursor {
  at: string;
  id: string;
}

/** SQL for a row's `cursor_at` from a timestamptz column. */
export const cursorAt = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at`;

export function decodeCursor(cursor: string | undefined): TimeCursor | null {
  if (!cursor) return null;
  const [at = '', id = ''] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const valid =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(at) && /^[0-9a-f-]{36}$/.test(id);
  return valid ? { at, id } : null;
}

export const encodeCursor = (row: { cursor_at: string; id: string }) =>
  Buffer.from(`${row.cursor_at}|${row.id}`, 'utf8').toString('base64url');
