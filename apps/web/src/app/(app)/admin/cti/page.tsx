// PBX admin panel (T-219, CTI-001): connections with live status, versioned edits that become
// active only after a passing connection test (AT-14), enable/disable and extension mapping.
// T-552: the plugins that may drive a connection come from the API.
import type { AdapterPlugin } from '../../../../features/channels/account-model.ts';
import { ConnectionsAdmin } from '../../../../features/cti/ConnectionsAdmin.tsx';
import type { Connection } from '../../../../features/cti/connection-model.ts';
import type { Session } from '../../../../lib/auth/store.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';
import { getT } from '../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';
const MODE_KEY = 'cti.connection_test_mode';

/** Where connection tests run, when the caller may read settings. */
async function testMode(session: Session): Promise<'gateway' | 'api' | null> {
  const response = await apiFetch(session, '/admin/settings?namespace=cti');
  if (!response.ok) return null;
  const settings = (await response.json()) as { key: string; value: unknown }[];
  return settings.find((item) => item.key === MODE_KEY)?.value === 'api' ? 'api' : 'gateway';
}

/** Plugins enabled for the tenant with a PBX adapter; none when the API refuses. */
async function pluginDrivers(session: Session): Promise<AdapterPlugin[]> {
  const response = await apiFetch(session, '/cti/plugin-drivers');
  return response.ok ? ((await response.json()) as AdapterPlugin[]) : [];
}

export default async function CtiAdminPage() {
  const t = await getT();
  const session = await requireSession('/admin/cti');
  const response = await apiFetch(session, '/cti/connections');
  if (!response.ok) {
    const key = response.status === 403 ? 'common.forbidden' : 'common.error';
    return (
      <main className="flex flex-col gap-2 p-6">
        <h1 className="text-xl font-semibold">{t('cti.admin.title')}</h1>
        <p role="alert" className="text-danger-600">
          {t(key)}
        </p>
      </main>
    );
  }
  const connections = (await response.json()) as Connection[];
  const [mode, plugins] = await Promise.all([testMode(session), pluginDrivers(session)]);
  return (
    <main className="flex max-w-6xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">{t('cti.admin.title')}</h1>
        <p className="text-sm text-muted">{t('cti.admin.intro')}</p>
        <p className="text-sm">
          <a className="text-brand-700 underline" href="/admin/cti/queues">
            {t('nav.ctiQueues')}
          </a>
        </p>
        {mode ? (
          <p className="text-sm">
            {t('cti.admin.testMode', { mode: t(`cti.admin.testMode.${mode}`) })}{' '}
            <a className="text-brand-700 underline" href={`/admin/settings/${MODE_KEY}`}>
              {t('cti.admin.testMode.change')}
            </a>
          </p>
        ) : null}
      </header>
      <ConnectionsAdmin connections={connections} plugins={plugins} />
    </main>
  );
}
