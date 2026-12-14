// Support cases (T-550): the cases in the caller's `support.case.view` scope (an agent's own, a
// supervisor's team), newest first, filtered by status, 50 a page. Each opens the case page.
import { formatDate, formatNumber, type Locale, type Translate } from '@lavin/i18n';
import Link from 'next/link';
import { loadCases } from '../../../../features/support/case-load.ts';
import {
  CASE_FILTERS,
  caseCursor,
  caseFilter,
  overdue,
  type Case,
  type CaseFilter,
} from '../../../../features/support/case-model.ts';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../../lib/locale.ts';
import { requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
const HEADINGS = [
  'support.case.number',
  'support.case.title',
  'support.case.status',
  'support.case.slaDue',
  'support.case.created',
] as const;

function Row(props: { item: Case; t: Translate; locale: Locale }) {
  const { item, t, locale } = props;
  const when = (iso: string) => formatDate(new Date(iso), { locale, withTime: true });
  return (
    <tr className="border-t border-line">
      <td className="p-2">{formatNumber(item.number, locale)}</td>
      <td className="p-2">
        <Link className="underline" href={`/support/cases/${item.id}`}>
          <bdi>{item.title}</bdi>
        </Link>
      </td>
      <td className="p-2">{t(`support.case.status.${item.status}`)}</td>
      <td className={overdue(item) ? 'p-2 font-semibold text-danger-600' : 'p-2'}>
        {item.sla_due_at ? when(item.sla_due_at) : '—'}
      </td>
      <td className="p-2">{when(item.created_at)}</td>
    </tr>
  );
}

function Table(props: { items: Case[]; t: Translate; locale: Locale }) {
  const { items, t } = props;
  if (items.length === 0) return <p>{t('support.cases.empty')}</p>;
  return (
    <table className="w-full text-start text-sm">
      <caption className="sr-only">{t('support.cases.caption')}</caption>
      <thead>
        <tr>
          {HEADINGS.map((key) => (
            <th key={key} scope="col" className="p-2 text-start font-semibold">
              {t(key)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {items.map((item) => (
          <Row key={item.id} item={item} t={t} locale={props.locale} />
        ))}
      </tbody>
    </table>
  );
}

function Filters({ status, t }: { status: CaseFilter; t: Translate }) {
  return (
    <nav aria-label={t('support.case.status')} className="flex flex-wrap gap-3 text-sm">
      {CASE_FILTERS.map((filter) => (
        <Link
          key={filter}
          href={`/support/cases?status=${filter}`}
          aria-current={filter === status ? 'page' : undefined}
          className={filter === status ? 'font-semibold underline' : 'underline'}
        >
          {t(`support.case.status.${filter}`)}
        </Link>
      ))}
    </nav>
  );
}

export default async function CasesPage(props: {
  searchParams: Promise<{ status?: string; cursor?: string }>;
}) {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const search = await props.searchParams;
  const status = caseFilter(search.status);
  const session = await requireSession('/support/cases');
  const page = await loadCases(session, { status, cursor: caseCursor(search.cursor) });
  if (!page) return <Forbidden title="support.cases.title" />;
  const older = page.next_cursor
    ? `/support/cases?status=${status}&cursor=${encodeURIComponent(page.next_cursor)}`
    : null;
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t('support.cases.title')}</h1>
      <Filters status={status} t={t} />
      <Table items={page.items} t={t} locale={locale} />
      {older ? (
        <Link className="text-sm underline" href={older}>
          {t('support.cases.older')}
        </Link>
      ) : null}
    </main>
  );
}
