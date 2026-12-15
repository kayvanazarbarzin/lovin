// Channel accounts admin (T-341, AT-14): Bale/Telegram/email/plugin accounts with versioned edits
// that become active only after a passing connection test, and rollback. Credentials are
// write-only. T-552: the plugins that may drive an account come from the API. T-531: the ready SMS
// panels (templates only, no secret) come from `@lavin/settings`, read here on the server.
import { SMS_PRESETS } from '@lavin/settings';
import type { AdapterPlugin, ChannelAccount } from '../../../../features/channels/account-model.ts';
import { AccountsAdmin } from '../../../../features/channels/AccountsAdmin.tsx';
import type { Session } from '../../../../lib/auth/store.ts';
import { loadMe } from '../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';
import { getT } from '../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';

const smsPresets = Object.entries(SMS_PRESETS).map(([id, preset]) => ({
  id,
  secrets: preset.secrets,
  template: JSON.stringify(preset.template, null, 2),
}));

/** Plugins enabled for the tenant with a channel adapter; none when the API refuses. */
async function pluginDrivers(session: Session): Promise<AdapterPlugin[]> {
  const response = await apiFetch(session, '/channels/plugin-drivers');
  return response.ok ? ((await response.json()) as AdapterPlugin[]) : [];
}

export default async function ChannelsAdminPage() {
  const t = await getT();
  const session = await requireSession('/admin/channels');
  const [response, me] = await Promise.all([apiFetch(session, '/channels/accounts'), loadMe()]);
  if (!response.ok) {
    const key = response.status === 403 ? 'common.forbidden' : 'common.error';
    return (
      <main className="flex flex-col gap-2 p-6">
        <h1 className="text-xl font-semibold">{t('channels.admin.title')}</h1>
        <p role="alert" className="text-danger-600">
          {t(key)}
        </p>
      </main>
    );
  }
  const accounts = (await response.json()) as ChannelAccount[];
  const canConfigure = Boolean(me?.permissions['channels.account.configure']);
  const plugins = canConfigure ? await pluginDrivers(session) : [];
  return (
    <main className="flex max-w-7xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">{t('channels.admin.title')}</h1>
        <p className="text-sm text-muted">{t('channels.admin.intro')}</p>
      </header>
      <AccountsAdmin
        accounts={accounts}
        canConfigure={canConfigure}
        plugins={plugins}
        smsPresets={canConfigure ? smsPresets : []}
      />
    </main>
  );
}
