// Plugins (T-545, ADR-012 §4): installed plugins and this organization's switch. The API answers
// only a tenant-wide `iam.role.manage` grant; enabling waits for a second admin.
import { PluginList } from '../../../../features/plugins/PluginList.tsx';
import { PluginSlot } from '../../../../features/plugins/PluginSlot.tsx';
import type { PluginsView } from '../../../../features/plugins/model.ts';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getT } from '../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';
import { userNames } from '../users/actions.ts';

export const dynamic = 'force-dynamic';

export default async function PluginsPage() {
  const t = await getT();
  const session = await requireSession('/admin/plugins');
  const response = await apiFetch(session, '/admin/plugins');
  if (response.status === 403) return <Forbidden title="plugins.title" />;
  if (!response.ok) throw new Error(`plugins: ${response.status}`);
  const view = (await response.json()) as PluginsView;
  const names = await userNames(
    view.plugins.flatMap((plugin) => (plugin.pending ? [plugin.pending.requested_by] : [])),
  );
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">{t('plugins.title')}</h1>
        <p className="text-sm text-muted">{t('plugins.intro')}</p>
      </header>
      <PluginList view={view} names={names} />
      <PluginSlot slot="settings.section" />
    </main>
  );
}
