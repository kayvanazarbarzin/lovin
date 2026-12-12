// Server-side reads of the nurture pages (T-515): the channel accounts a send step may use (empty
// without `channels.account.view`: the editor then takes an account id as text).
import type { Session } from '../../lib/auth/store.ts';
import { apiFetch } from '../../lib/session.ts';

export async function channelAccounts(session: Session) {
  const response = await apiFetch(session, '/channels/accounts');
  return response.ok
    ? ((await response.json()) as { id: string; display_name: string; provider: string }[])
    : [];
}
