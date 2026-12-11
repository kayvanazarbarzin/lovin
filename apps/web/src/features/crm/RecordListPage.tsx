// The account or contact list (T-539): search by name, "mine only", one account's contacts, and
// paging, all inside the caller's scope (the API filters). The create link follows the grant.
import type { Translate } from '@lavin/i18n';
import type { Session } from '../../lib/auth/store.ts';
import { UUID } from '../../lib/api-call.ts';
import { getLocale, getT } from '../../lib/locale.ts';
import { loadMe } from '../../lib/me.ts';
import { allows } from '../../lib/navigation.ts';
import { requireSession } from '../../lib/session.ts';
import { Forbidden } from '../shell/Forbidden.tsx';
import { loadPage, loadRecord } from './load.ts';
import { ENTITY, type CrmKind } from './model.ts';
import { RecordTable } from './RecordTable.tsx';

export type Search = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '');

function readSearch(search: Search) {
  const account = one(search['account']);
  return {
    q: one(search['q']).trim().slice(0, 100),
    mine: one(search['mine']) === '1',
    accountId: UUID.test(account) ? account : '',
    cursor: one(search['cursor']),
  };
}
type Filter = ReturnType<typeof readSearch>;

function nextHref(kind: CrmKind, filter: Filter, cursor: string | null) {
  if (!cursor) return null;
  const params = new URLSearchParams({ cursor });
  if (filter.q) params.set('q', filter.q);
  if (filter.mine) params.set('mine', '1');
  if (filter.accountId) params.set('account', filter.accountId);
  return `/crm/${kind}?${params.toString()}`;
}

function SearchForm({ filter, t }: { filter: Filter; t: Translate }) {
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
      {filter.accountId ? <input type="hidden" name="account" value={filter.accountId} /> : null}
      <button type="submit" className="rounded-control border border-line px-3 py-2 text-sm">
        {t('crm.searchButton')}
      </button>
    </form>
  );
}

async function AccountFilter(props: { session: Session; kind: CrmKind; accountId: string }) {
  const t = await getT();
  const account = await loadRecord(props.session, 'accounts', props.accountId);
  return (
    <p className="flex gap-3 text-sm">
      <span>{t('crm.accountFilter', { name: account?.name ?? '—' })}</span>
      <a href={`/crm/${props.kind}`} className="text-brand-700 underline">
        {t('crm.clearFilter')}
      </a>
    </p>
  );
}

export async function RecordListPage({ kind, search }: { kind: CrmKind; search: Search }) {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession(`/crm/${kind}`);
  const filter = readSearch(search);
  const me = await loadMe();
  const ownerId = filter.mine ? me?.id : undefined;
  const page = await loadPage(session, kind, { ...filter, ...(ownerId ? { ownerId } : {}) });
  if (!page) return <Forbidden title={`crm.${kind}.title`} />;
  const next = nextHref(kind, filter, page.next_cursor);
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">{t(`crm.${kind}.title`)}</h1>
        {allows(me?.permissions ?? {}, `crm.${ENTITY[kind]}.create`) ? (
          <a href={`/crm/${kind}/new`} className="text-brand-700 underline">
            {t(`crm.${kind}.new`)}
          </a>
        ) : null}
      </header>
      <SearchForm filter={filter} t={t} />
      {filter.accountId && kind === 'contacts' ? (
        <AccountFilter session={session} kind={kind} accountId={filter.accountId} />
      ) : null}
      <RecordTable
        kind={kind}
        records={page.items}
        caption={t(`crm.${kind}.title`)}
        t={t}
        locale={locale}
      />
      {next ? (
        <a href={next} className="text-sm text-brand-700 underline">
          {t('crm.next')}
        </a>
      ) : null}
    </main>
  );
}
