// Channel accounts admin (T-341, AT-14): Bale/Telegram/email accounts with versioned edits that
// become active only after a passing connection test, and rollback. Credentials are write-only.
import type { ChannelAccount } from '../../../../features/channels/account-model.ts';
import { AccountsAdmin } from '../../../../features/channels/AccountsAdmin.tsx';
import { loadMe } from '../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';
import { getT } from '../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';

export default async function ChannelsAdminPage() {
  const t = await getT();
  const session = await requireSession('/admin/channels');
  const [response, me] = await Promise.all([apiFetch(session, '/channels/accounts'), loadMe()]);
  if (!response.ok) {
    const key = response.status === 403 ? 'common.forbidden' : 'common.error';
    return (
      <main className="p-6">
        <p role="alert" className="text-danger-600">
          {t(key)}
        </p>
      </main>
    );
  }
  const accounts = (await response.json()) as ChannelAccount[];
  const canConfigure = Boolean(me?.permissions['channels.account.configure']);
  return (
    <main className="flex max-w-7xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">{t('channels.admin.title')}</h1>
        <p className="text-sm text-muted">{t('channels.admin.intro')}</p>
      </header>
      <AccountsAdmin accounts={accounts} canConfigure={canConfigure} />
    </main>
  );
}
