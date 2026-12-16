// Ad platform connectors (T-508, MKT-008): the system admin (`admin.integrations.manage`) defines
// how each ad account's daily figures are read from the platform's API and sees each connector's
// health. The API refuses everyone else and answers 404 FEATURE_DISABLED while ads are off.
import type { AdConnectorItem } from '../../../../features/marketing/ad-connector-model.ts';
import { AdConnectorsAdmin } from '../../../../features/marketing/AdConnectorsAdmin.tsx';
import { getT } from '../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

async function refusal(response: Response) {
  if (response.status === 403) return 'common.forbidden' as const;
  const body = (await response.json().catch(() => ({}))) as { code?: unknown };
  return body.code === 'FEATURE_DISABLED' ? ('adConnectors.featureOff' as const) : ('common.error' as const);
}

export default async function AdConnectorsPage() {
  const t = await getT();
  const session = await requireSession('/admin/ads');
  const response = await apiFetch(session, '/marketing/ad-connectors');
  const header = (
    <header className="flex flex-col gap-1">
      <h1 className="text-xl font-semibold">{t('adConnectors.title')}</h1>
      <p className="text-sm text-muted">{t('adConnectors.intro')}</p>
    </header>
  );
  if (!response.ok)
    return (
      <main className="flex flex-col gap-2 p-6">
        {header}
        <p role="alert" className="text-danger-600">
          {t(await refusal(response))}
        </p>
      </main>
    );
  const { items } = (await response.json()) as { items: AdConnectorItem[] };
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      {header}
      <AdConnectorsAdmin items={items} />
    </main>
  );
}
