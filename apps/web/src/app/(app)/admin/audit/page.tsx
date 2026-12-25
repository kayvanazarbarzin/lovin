// The audit log (T-612): `GET /audit/events` for `admin.audit.read`, newest first. The address holds
// the filters (days, record type, and one person, record or request) and the API's cursor.
import type { Translate } from '@lavin/i18n';
import {
  apiQuery,
  pageHref,
  readCursor,
  readFilters,
  typeOptions,
  type AuditFilters as Filters,
  type AuditPage,
} from '../../../../features/audit/audit-model.ts';
import { AuditFilters } from '../../../../features/audit/AuditFilters.tsx';
import { AuditTable } from '../../../../features/audit/AuditTable.tsx';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';
import { userNames } from '../users/actions.ts';

export const dynamic = 'force-dynamic';

/** What a row's link narrowed the list to, with the way back to every event. */
function Narrowed(props: { filters: Filters; names: Record<string, string>; t: Translate }) {
  const { filters, names, t } = props;
  const { actor, record, request, ...others } = filters;
  const parts = [
    actor ? t('audit.narrowed.actor', { name: names[actor] ?? actor }) : null,
    record ? t('audit.narrowed.record', { id: record }) : null,
    request ? t('audit.narrowed.request', { id: request }) : null,
  ].filter((part) => part !== null);
  if (parts.length === 0) return null;
  return (
    <p className="flex flex-wrap gap-2 text-sm" data-testid="narrowed">
      <span>{t('audit.narrowed')}</span>
      <bdi>{parts.join(t('common.listSeparator'))}</bdi>
      <a href={pageHref(others)} className="text-brand-700 underline">
        {t('audit.clear')}
      </a>
    </p>
  );
}

export default async function AuditLogPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await props.searchParams;
  const filters = readFilters(params);
  const cursor = readCursor(params);
  const session = await requireSession(pageHref(filters, cursor));
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const response = await apiFetch(session, `/audit/events?${apiQuery(filters, cursor)}`);
  if (response.status === 403) return <Forbidden title="audit.title" />;
  if (!response.ok) throw new Error(`audit events: ${response.status}`);
  const page = (await response.json()) as AuditPage;
  const people = page.items.filter((event) => event.actor_type === 'user');
  const names = await userNames([
    ...people.map((event) => event.actor_id),
    ...(filters.actor ? [filters.actor] : []),
  ]);
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1>{t('audit.title')}</h1>
      <p className="text-sm text-muted">{t('audit.intro')}</p>
      <AuditFilters filters={filters} types={typeOptions(t, filters.type)} />
      <Narrowed filters={filters} names={names} t={t} />
      <AuditTable events={page.items} view={{ filters, names, t, locale }} />
      {page.next_cursor ? (
        <a href={pageHref(filters, page.next_cursor)} className="text-sm text-brand-700 underline">
          {t('audit.older')}
        </a>
      ) : null}
    </main>
  );
}
