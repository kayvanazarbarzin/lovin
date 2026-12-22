// The lead list (T-540): search, "mine only", status and source filters and paging, all inside the
// caller's scope (the API filters). The score column shows the manual override when there is one.
// T-596: the account column names the lead's account when the caller may open it; `?account=`
// lists one account's leads.
import { formatDate, formatNumber, type Locale, type Translate } from '@lavin/i18n';
import { Bidi } from '@lavin/ui';
import { getLocale, getT } from '../../lib/locale.ts';
import { loadMe } from '../../lib/me.ts';
import { allows } from '../../lib/navigation.ts';
import { requireSession } from '../../lib/session.ts';
import { Forbidden } from '../shell/Forbidden.tsx';
import { loadAccountNames, loadLeads } from './lead-load.ts';
import {
  LEAD_SOURCES,
  LEAD_STATUSES,
  leadListHref,
  leadName,
  readLeadSearch,
  shownScore,
  type Lead,
  type LeadFilter,
} from './lead-model.ts';

type Search = Record<string, string | string[] | undefined>;
const SELECT = 'h-10 rounded-control border border-line bg-surface px-3 text-sm text-ink';

function FilterSelect(props: {
  name: 'status' | 'source';
  value: string | undefined;
  options: readonly string[];
  t: Translate;
}) {
  const { name, t } = props;
  const prefix = name === 'status' ? 'crm.leadStatus' : 'crm.leadSource';
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={`lead-filter-${name}`} className="text-sm font-medium">
        {t(`crm.field.${name}`)}
      </label>
      <select
        id={`lead-filter-${name}`}
        name={name}
        defaultValue={props.value ?? ''}
        className={SELECT}
      >
        <option value="">{t('crm.filter.all')}</option>
        {props.options.map((option) => (
          <option key={option} value={option}>
            {t(`${prefix}.${option}` as Parameters<Translate>[0])}
          </option>
        ))}
      </select>
    </div>
  );
}

function LeadSearch({ filter, t }: { filter: LeadFilter; t: Translate }) {
  return (
    <form method="get" role="search" className="flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1 text-sm font-medium">
        {t('crm.search')}
        <input
          name="q"
          defaultValue={filter.q}
          className="rounded-control border border-line p-2"
        />
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="mine" value="1" defaultChecked={filter.mine} />
        {t('crm.mine')}
      </label>
      <FilterSelect name="status" value={filter.status} options={LEAD_STATUSES} t={t} />
      <FilterSelect name="source" value={filter.source} options={LEAD_SOURCES} t={t} />
      {filter.accountId ? <input type="hidden" name="account" value={filter.accountId} /> : null}
      <button type="submit" className="rounded-control border border-line px-3 py-2 text-sm">
        {t('crm.searchButton')}
      </button>
    </form>
  );
}

const HEADS = [
  'full_name',
  'phone',
  'account_id',
  'status',
  'source',
  'score',
  'created_at',
] as const;
type Names = Map<string, string>;

function AccountCell({ id, names }: { id: string | null | undefined; names: Names }) {
  const name = id ? names.get(id) : undefined;
  if (!id || !name) return <td className="p-2" />;
  return (
    <td className="p-2">
      <a href={`/crm/accounts/${id}`} className="text-brand-700 underline">
        <bdi>{name}</bdi>
      </a>
    </td>
  );
}

interface TableProps {
  leads: Lead[];
  names: Names;
  t: Translate;
  locale: Locale;
}

function LeadRow({ lead, names, t, locale }: Omit<TableProps, 'leads'> & { lead: Lead }) {
  return (
    <tr className="border-b border-line">
      <td className="p-2">
        <a href={`/crm/leads/${lead.id}`} className="text-brand-700 underline">
          <bdi>{leadName(lead)}</bdi>
        </a>
      </td>
      <td className="p-2">
        <Bidi dir="ltr">{lead.phone ?? ''}</Bidi>
      </td>
      <AccountCell id={lead.account_id} names={names} />
      <td className="p-2">{t(`crm.leadStatus.${lead.status}`)}</td>
      <td className="p-2">{t(`crm.leadSource.${lead.source}`)}</td>
      <td className="p-2">{formatNumber(shownScore(lead), locale)}</td>
      <td className="p-2">{formatDate(new Date(lead.created_at), { locale })}</td>
    </tr>
  );
}

function LeadTable({ leads, names, t, locale }: TableProps) {
  if (leads.length === 0) return <p className="text-sm text-muted">{t('crm.leads.none')}</p>;
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{t('crm.leads.title')}</caption>
      <thead>
        <tr className="border-b border-line">
          {HEADS.map((field) => (
            <th key={field} className="p-2 text-start">
              {t(`crm.field.${field}`)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {leads.map((lead) => (
          <LeadRow key={lead.id} lead={lead} names={names} t={t} locale={locale} />
        ))}
      </tbody>
    </table>
  );
}

function AccountLine(props: { filter: LeadFilter; names: Names; t: Translate }) {
  const { filter, t } = props;
  if (!filter.accountId) return null;
  const name = props.names.get(filter.accountId) ?? '—';
  return (
    <p className="flex gap-3 text-sm">
      <span>{t('crm.leads.accountFilter', { name })}</span>
      <a href={leadListHref({ ...filter, accountId: '' })} className="text-brand-700 underline">
        {t('crm.clearFilter')}
      </a>
    </p>
  );
}

export async function LeadListPage({ search }: { search: Search }) {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession('/crm/leads');
  const filter = readLeadSearch(search);
  const me = await loadMe();
  const ownerId = filter.mine ? me?.id : undefined;
  const page = await loadLeads(session, { ...filter, ...(ownerId ? { ownerId } : {}) });
  if (!page) return <Forbidden title="crm.leads.title" />;
  const names = allows(me?.permissions ?? {}, 'crm.account.view')
    ? await loadAccountNames(session, [
        filter.accountId,
        ...page.items.map((lead) => lead.account_id),
      ])
    : new Map<string, string>();
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">{t('crm.leads.title')}</h1>
        {allows(me?.permissions ?? {}, 'crm.lead.create') ? (
          <a href="/crm/leads/new" className="text-brand-700 underline">
            {t('crm.leads.new')}
          </a>
        ) : null}
      </header>
      <LeadSearch filter={filter} t={t} />
      <AccountLine filter={filter} names={names} t={t} />
      <LeadTable leads={page.items} names={names} t={t} locale={locale} />
      {page.next_cursor ? (
        <a
          href={leadListHref(filter, page.next_cursor)}
          className="text-sm text-brand-700 underline"
        >
          {t('crm.next')}
        </a>
      ) : null}
    </main>
  );
}
