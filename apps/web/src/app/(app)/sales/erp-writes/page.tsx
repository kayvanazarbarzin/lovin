// ERP send approvals (T-553, SALE-011): a person with `sales.erp_write.approve` sees the requests
// of their scope by state (pending first) and approves or rejects the pending ones. The API refuses
// everyone else and answers 404 FEATURE_DISABLED while `feature.sales.erp_write` is off.
import Link from 'next/link';
import { ErpWriteApprovals } from '../../../../features/sales/ErpWriteApprovals.tsx';
import {
  ERP_WRITE_STATUSES,
  isStatus,
  statusKey,
  type ErpWrite,
  type ErpWriteStatus,
} from '../../../../features/sales/erp-write-model.ts';
import { getT } from '../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

async function refusal(response: Response) {
  if (response.status === 403) return 'common.forbidden' as const;
  const body = (await response.json().catch(() => ({}))) as { code?: unknown };
  return body.code === 'FEATURE_DISABLED'
    ? ('erpWrite.featureOff' as const)
    : ('common.error' as const);
}

function StatusLinks(props: { current: ErpWriteStatus; t: Awaited<ReturnType<typeof getT>> }) {
  return (
    <nav aria-label={props.t('erpWrite.byStatus')} className="flex flex-wrap gap-3 text-sm">
      {ERP_WRITE_STATUSES.map((status) => (
        <Link
          key={status}
          href={`/sales/erp-writes?status=${status}`}
          aria-current={status === props.current ? 'page' : undefined}
          className={status === props.current ? 'font-semibold underline' : 'underline'}
        >
          {props.t(statusKey(status))}
        </Link>
      ))}
    </nav>
  );
}

export default async function ErpWritesPage(props: {
  searchParams: Promise<{ status?: string | string[] }>;
}) {
  const t = await getT();
  const asked = (await props.searchParams).status;
  const status = isStatus(asked) ? asked : 'pending';
  const session = await requireSession('/sales/erp-writes');
  const response = await apiFetch(session, `/sales/erp-writes?status=${status}`);
  const header = (
    <header className="flex flex-col gap-1">
      <h1 className="text-xl font-semibold">{t('erpWrite.approvals')}</h1>
      <p className="text-sm text-muted">{t('erpWrite.approvalsIntro')}</p>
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
  const { items } = (await response.json()) as { items: ErpWrite[] };
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      {header}
      <StatusLinks current={status} t={t} />
      <ErpWriteApprovals items={items} />
    </main>
  );
}
