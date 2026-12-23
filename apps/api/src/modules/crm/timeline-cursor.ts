// The keyset cursor shared by every timeline source: newest first by (instant, id).
export interface TimelineCursor {
  at: string;
  id: string;
}

/** What a source shared by several records' timelines reads: the items about one record. */
export interface RelatedQuery {
  /** `id` is the Lavin id, `ref` the Corteza one (older tasks point at it). */
  related: { type: 'contact' | 'deal' | 'lead'; id: string; ref: string };
  cursor?: TimelineCursor;
  limit: number;
}

/** The keyset condition after `cursor` (its instant and id at `$2`, `$3`); empty on the first page. */
export const cursorClause = (id: string, at: string, cursor: TimelineCursor | undefined) =>
  cursor ? `AND (${at}, ${id}) < ($2::timestamptz, $3)` : '';

export const parameters = (contact: unknown, cursor: TimelineCursor | undefined) =>
  cursor ? [contact, cursor.at, cursor.id] : [contact];

export const encodeTimelineCursor = (item: TimelineCursor) =>
  Buffer.from(JSON.stringify({ at: item.at, id: item.id })).toString('base64url');

export function decodeTimelineCursor(value?: string) {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString()) as Record<
      string,
      unknown
    >;
    if (typeof parsed['at'] !== 'string' || Number.isNaN(Date.parse(parsed['at']))) return null;
    return typeof parsed['id'] === 'string' ? { at: parsed['at'], id: parsed['id'] } : null;
  } catch {
    return null;
  }
}
