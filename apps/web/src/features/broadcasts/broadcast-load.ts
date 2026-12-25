// Server-side reads of the broadcast pages (T-614). `null` means the API refused (403) or hides the
// broadcast (404: absent, or neither the reader's own nor in their approve scope).
import type { Session } from '../../lib/auth/store.ts';
import { allows, type Permissions } from '../../lib/navigation.ts';
import { apiFetch } from '../../lib/session.ts';
import { readJson } from '../crm/load.ts';
import type { Segment } from '../marketing/campaign-model.ts';
import type { Broadcast, BroadcastPage, SendingAccount } from './broadcast-model.ts';

export interface BroadcastQuery {
  status?: Broadcast['status'];
  cursor?: string;
  limit?: number;
}

export function pageQuery({ status, cursor, limit }: BroadcastQuery) {
  return new URLSearchParams({
    ...(status ? { status } : {}),
    ...(cursor ? { cursor } : {}),
    ...(limit ? { limit: String(limit) } : {}),
  }).toString();
}

/** One page; a cursor the API refuses (stale or edited address) gives the first page instead. */
export async function loadBroadcasts(
  session: Session,
  query: BroadcastQuery,
): Promise<BroadcastPage | null> {
  const response = await apiFetch(session, `/channels/broadcasts?${pageQuery(query)}`);
  if (response.status === 400 && query.cursor) {
    const { cursor: _refused, ...first } = query;
    return loadBroadcasts(session, first);
  }
  if (response.status === 403) return null;
  if (!response.ok) throw new Error(`broadcasts: ${response.status}`);
  return (await response.json()) as BroadcastPage;
}

export const loadBroadcast = (session: Session, id: string) =>
  readJson<Broadcast>(session, `/channels/broadcasts/${id}`);

/** Account names as far as the reader may know them: the sending accounts of the list, or every
 * account with `channels.account.view`. */
export async function accountNames(
  session: Session,
  permissions: Permissions,
  sending: SendingAccount[],
): Promise<Record<string, string>> {
  const all = allows(permissions, 'channels.account.view')
    ? await readJson<SendingAccount[]>(session, '/channels/accounts')
    : null;
  return Object.fromEntries([...sending, ...(all ?? [])].map((one) => [one.id, one.display_name]));
}

/** The saved segments of a reader who may see them; a denied call would write an audit row. */
export async function loadSegments(session: Session, permissions: Permissions) {
  if (!allows(permissions, 'marketing.campaign.view')) return [];
  return (await readJson<{ items: Segment[] }>(session, '/marketing/segments'))?.items ?? [];
}
