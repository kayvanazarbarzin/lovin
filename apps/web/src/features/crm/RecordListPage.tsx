// The account or contact list (T-539): search by name, "mine only", one account's contacts, and
// paging, all inside the caller's scope (the API filters). Accounts also filter by customer type,
// tier, industry and province and show the list labels (T-536), and by customer group with
// `crm.group.view` (T-537). The create link follows the grant.
import type { Locale, Translate } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import type { ReactNode } from 'react';
import type { Session } from '../../lib/auth/store.ts';
import { UUID } from '../../lib/api-call.ts';
import { getLocale, getT } from '../../lib/locale.ts';
import { loadMe } from '../../lib/me.ts';
import { allows } from '../../lib/navigation.ts';
import { requireSession } from '../../lib/session.ts';
import { Forbidden } from '../shell/Forbidden.tsx';
import {
  ACCOUNT_FILTERS,
  type Choice,
  accountDisplay,
  FILTER_VALUE,
  NO_CHOICES,
  type AccountChoices,
  type AccountFilter as FilterName,
} from './account-model.ts';
import { AccountFilterFields } from './AccountFilterFields.tsx';
import { groupChoices } from './group-load.ts';
import { loadChoices, loadPage, loadRecord } from './load.ts';
import { ENTITY, type CrmKind, type CrmRecord } from './model.ts';
import { RecordTable } from './RecordTable.tsx';

export type Search = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '');

function readSearch(search: Search) {
  const account = one(search['account']);
  const exact: Partial<Record<FilterName, string>> = {};
  for (const name of ACCOUNT_FILTERS) {
    const value = one(search[name]);
    if (FILTER_VALUE.test(value)) exact[name] = value;
  }
  return {
    q: one(search['q']).trim().slice(0, 100),
    mine: one(search['mine']) === '1',
    accountId: UUID.test(account) ? account : '',
    exact,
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
  for (const [name, value] of Object.entries(filter.exact)) params.set(name, value);
  return `/crm/${kind}?${params.toString()}`;
}

function SearchForm(props: { filter: Filter; t: Translate; children?: ReactNode }) {
  const { filter, t } = props;
  return (
    <form method="get" role="search" className="flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1 text-sm font-medium">
        {t('crm.search')}
        <input
          type="search"
          name="q"
          autoComplete="off"
          defaultValue={filter.q}
          className="h-10 rounded-control border border-line px-3 text-sm"
        />
      </label>
      <label className="flex h-10 items-center gap-2 text-sm">
        <input type="checkbox" name="mine" value="1" defaultChecked={filter.mine} />
        {t('crm.mine')}
      </label>
      {props.children}
      {filter.accountId ? <input type="hidden" name="account" value={filter.accountId} /> : null}
      <Button type="submit" variant="secondary">
        {t('crm.searchButton')}
      </Button>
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

function NextLink({ href, t }: { href: string | null; t: Translate }) {
  if (!href) return null;
  return (
    <a href={href} className="text-sm text-brand-700 underline">
      {t('crm.next')}
    </a>
  );
}

function ListHeader(props: { kind: CrmKind; canCreate: boolean; t: Translate }) {
  const { kind, t } = props;
  return (
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h1>{t(`crm.${kind}.title`)}</h1>
      <div className="flex flex-wrap gap-4">
        {kind === 'accounts' ? (
          <a href="/crm/accounts/problems" className="text-brand-700 underline">
            {t('crm.accountProblems.title')}
          </a>
        ) : null}
        {props.canCreate ? (
          <a href={`/crm/${kind}/new`} className="text-brand-700 underline">
            {t(`crm.${kind}.new`)}
          </a>
        ) : null}
      </div>
    </header>
  );
}

/** Account labels for the table (T-536); contacts show their stored values. */
function shownBy(
  kind: CrmKind,
  context: { choices: AccountChoices; t: Translate; locale: Locale },
) {
  return kind === 'accounts' ? (record: CrmRecord) => accountDisplay(record, context) : undefined;
}

/** The account filter lists; groups only with `crm.group.view`. */
async function loadFilters(session: Session, kind: CrmKind, canGroup: boolean) {
  if (kind !== 'accounts') return { choices: NO_CHOICES, groups: [] as Choice[] };
  const [choices, groups] = await Promise.all([
    loadChoices(session),
    canGroup ? groupChoices(session) : [],
  ]);
  return { choices, groups };
}

async function loadList(kind: CrmKind, search: Search) {
  const session = await requireSession(`/crm/${kind}`);
  const filter = readSearch(search);
  const me = await loadMe();
  const permissions = me?.permissions ?? {};
  const ownerId = filter.mine ? me?.id : undefined;
  const canGroup = allows(permissions, 'crm.group.view');
  // Without the grant the API refuses a group filter, so the page drops it instead of failing.
  if (!canGroup) delete filter.exact.group;
  const [page, filters] = await Promise.all([
    loadPage(session, kind, { ...filter, ...(ownerId ? { ownerId } : {}) }),
    loadFilters(session, kind, canGroup),
  ]);
  const canCreate = allows(permissions, `crm.${ENTITY[kind]}.create`);
  return { session, filter, page, canCreate, ...filters };
}

export async function RecordListPage({ kind, search }: { kind: CrmKind; search: Search }) {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const { session, filter, page, canCreate, choices, groups } = await loadList(kind, search);
  if (!page) return <Forbidden title={`crm.${kind}.title`} />;
  const shown = shownBy(kind, { choices, t, locale });
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <ListHeader kind={kind} canCreate={canCreate} t={t} />
      <SearchForm filter={filter} t={t}>
        {kind === 'accounts' ? (
          <AccountFilterFields
            choices={choices}
            groups={groups}
            exact={filter.exact}
            t={t}
            locale={locale}
          />
        ) : null}
      </SearchForm>
      {filter.accountId && kind === 'contacts' ? (
        <AccountFilter session={session} kind={kind} accountId={filter.accountId} />
      ) : null}
      <RecordTable
        kind={kind}
        records={page.items}
        caption={t(`crm.${kind}.title`)}
        t={t}
        locale={locale}
        {...(shown ? { shown } : {})}
      />
      <NextLink href={nextHref(kind, filter, page.next_cursor)} t={t} />
    </main>
  );
}
