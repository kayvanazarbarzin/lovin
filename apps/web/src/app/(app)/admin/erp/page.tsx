// ERP connector (T-509, SALE-011): the system admin (`admin.integrations.manage`) defines how
// Rahkaran's customers, products with prices and invoice status are read, and sees the
// connector's health and record counts. The API refuses everyone else and answers 404
// FEATURE_DISABLED while `feature.sales.erp` is off.
import type { ErpConnectorView } from '../../../../features/sales/erp-connector-model.ts';
import { ErpConnectorAdmin } from '../../../../features/sales/ErpConnectorAdmin.tsx';
import { getT } from '../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

async function refusal(response: Response) {
  if (response.status === 403) return 'common.forbidden' as const;
  const body = (await response.json().catch(() => ({}))) as { code?: unknown };
  return body.code === 'FEATURE_DISABLED'
    ? ('erpConnector.featureOff' as const)
    : ('common.error' as const);
}

export default async function ErpConnectorPage() {
  const t = await getT();
  const session = await requireSession('/admin/erp');
  const response = await apiFetch(session, '/sales/erp-connector');
  const header = (
    <header className="flex flex-col gap-1">
      <h1 className="text-xl font-semibold">{t('erpConnector.title')}</h1>
      <p className="text-sm text-muted">{t('erpConnector.intro')}</p>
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
  const view = (await response.json()) as ErpConnectorView;
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      {header}
      <ErpConnectorAdmin view={view} />
    </main>
  );
}
