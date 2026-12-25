// Broadcasts (T-614): `GET /channels/broadcasts` — the ones the reader made and the ones they may
// approve, newest first, 50 per page, all or by status. A person who may neither send nor approve
// sees the forbidden page.
import type { Translate } from '@lavin/i18n';
import Link from 'next/link';
import {
  accountNames,
  loadBroadcasts,
  pageQuery,
} from '../../../features/broadcasts/broadcast-load.ts';
import { SEND, type Broadcast } from '../../../features/broadcasts/broadcast-model.ts';
import { BroadcastTable } from '../../../features/broadcasts/BroadcastTable.tsx';
import { Forbidden } from '../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../lib/locale.ts';
import { loadMe } from '../../../lib/me.ts';
import { allows } from '../../../lib/navigation.ts';
import { requireSession } from '../../../lib/session.ts';

export const dynamic = 'force-dynamic';
// The API's paging cursor is base64url; anything else in the address is dropped, not forwarded.
const CURSOR = /^[A-Za-z0-9_-]{1,200}$/u;
const VIEWS = [undefined, 'draft', 'approved'] as const;
type Status = Broadcast['status'] | undefined;

const href = (status: Status, cursor?: string) => {
  const query = pageQuery({ ...(status ? { status } : {}), ...(cursor ? { cursor } : {}) });
  return query ? `/broadcasts?${query}` : '/broadcasts';
};

function Views({ current, t }: { current: Status; t: Translate }) {
  return (
    <nav className="flex gap-4 text-sm" aria-label={t('broadcast.views')}>
      {VIEWS.map((status) => (
        <Link
          key={status ?? 'all'}
          href={href(status)}
          aria-current={status === current ? 'page' : undefined}
          className={status === current ? 'font-semibold underline' : 'underline'}
        >
          {t(status ? `broadcast.status.${status}` : 'broadcast.views.all')}
        </Link>
      ))}
    </nav>
  );
}

export default async function BroadcastsPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [t, locale, search] = await Promise.all([getT(), getLocale(), props.searchParams]);
  const status = VIEWS.find((one) => one !== undefined && one === search['status']);
  const asked = search['cursor'];
  const cursor = typeof asked === 'string' && CURSOR.test(asked) ? asked : undefined;
  const session = await requireSession(href(status));
  const permissions = (await loadMe())?.permissions ?? {};
  const page = await loadBroadcasts(session, {
    ...(status ? { status } : {}),
    ...(cursor ? { cursor } : {}),
  });
  if (!page) return <Forbidden title="broadcast.title" />;
  const names = page.items.length ? await accountNames(session, permissions, page.accounts) : {};
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1>{t('broadcast.title')}</h1>
      <p className="text-sm">{t('broadcast.intro')}</p>
      {allows(permissions, SEND) ? (
        <p>
          <Link href="/broadcasts/new" className="text-brand-700 underline">
            {t('broadcast.new')}
          </Link>
        </p>
      ) : null}
      <Views current={status} t={t} />
      {page.items.length ? (
        <BroadcastTable items={page.items} names={names} t={t} locale={locale} />
      ) : (
        <p className="text-muted">{t('broadcast.empty')}</p>
      )}
      {page.next_cursor ? (
        <Link href={href(status, page.next_cursor)} className="text-sm underline">
          {t('broadcast.older')}
        </Link>
      ) : null}
    </main>
  );
}
