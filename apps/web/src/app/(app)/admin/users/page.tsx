// Users (T-346): search the tenant's profiles in the caller's `iam.user.read` scope; holders of a
// tenant-wide `iam.role.manage` open a user to change their roles.
import type { Translate } from '@lavin/i18n';
import { Bidi, Button, DataTable } from '@lavin/ui';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import type { UserSummary } from '../../../../features/users/model.ts';
import type { Session } from '../../../../lib/auth/store.ts';
import { getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { allows } from '../../../../lib/navigation.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

type Search = { q?: string | string[]; cursor?: string | string[] };
type UserPage = { items: UserSummary[]; next_cursor: string | null };
const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '');

/** One page of users, or null when the caller may not list them. */
async function loadUsers(session: Session, query: string, cursor: string) {
  const params = new URLSearchParams({ limit: '50' });
  if (query) params.set('q', query);
  if (cursor) params.set('cursor', cursor.slice(0, 400));
  const response = await apiFetch(session, `/admin/users?${params.toString()}`);
  if (response.status === 403) return null;
  if (!response.ok) throw new Error(`users: ${response.status}`);
  const page = (await response.json()) as UserPage;
  const next = page.next_cursor
    ? new URLSearchParams({ ...(query ? { q: query } : {}), cursor: page.next_cursor })
    : null;
  return { users: page.items, next: next && `/admin/users?${next.toString()}` };
}

export default async function UsersPage({ searchParams }: { searchParams: Promise<Search> }) {
  const t = await getT();
  const session = await requireSession('/admin/users');
  const search = await searchParams;
  const query = one(search.q).trim().slice(0, 100);
  const [page, me] = await Promise.all([loadUsers(session, query, one(search.cursor)), loadMe()]);
  if (!page) return <Forbidden title="users.title" />;
  const permissions = me?.permissions ?? {};
  const canManage = allows(permissions, 'iam.role.manage', 'tenant');
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <h1>{t('users.title')}</h1>
        <p className="text-sm text-muted">{t('users.intro')}</p>
        <AdminLinks permissions={permissions} t={t} />
      </header>
      <form method="get" className="flex items-end gap-2" role="search">
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t('users.search')}
          <input
            type="search"
            name="q"
            autoComplete="off"
            defaultValue={query}
            className="h-10 rounded-control border border-line px-3 text-sm"
          />
        </label>
        <Button type="submit" variant="secondary">
          {t('users.searchButton')}
        </Button>
      </form>
      <UserTable users={page.users} canManage={canManage} t={t} />
      {page.next ? (
        <a href={page.next} className="text-sm text-brand-700 underline">
          {t('users.next')}
        </a>
      ) : null}
    </main>
  );
}

function AdminLinks({ permissions, t }: { permissions: Record<string, string>; t: Translate }) {
  return (
    <nav className="flex gap-4 text-sm">
      {allows(permissions, 'iam.user.create', 'tenant') ? (
        <a href="/admin/users/new" className="text-brand-700 underline">
          {t('users.newUser')}
        </a>
      ) : null}
      {allows(permissions, 'iam.group.map', 'tenant') ? (
        <a href="/admin/users/groups" className="text-brand-700 underline">
          {t('users.groupsLink')}
        </a>
      ) : null}
    </nav>
  );
}

function UserRow({ user, canManage, t }: { user: UserSummary; canManage: boolean; t: Translate }) {
  const name = <bdi>{user.display_name}</bdi>;
  const active = user.status === 'active' && user.directory_active;
  return (
    <tr className="border-b border-line">
      <td>
        {canManage ? (
          <a href={`/admin/users/${user.id}`} className="text-brand-700 underline">
            {name}
          </a>
        ) : (
          name
        )}
      </td>
      <td>
        <Bidi dir="ltr">{user.username}</Bidi>
      </td>
      <td>{t(user.source === 'ad' ? 'users.source.ad' : 'users.source.local')}</td>
      <td>{t(active ? 'users.status.active' : 'users.status.disabled')}</td>
    </tr>
  );
}

function UserTable(props: { users: UserSummary[]; canManage: boolean; t: Translate }) {
  const { users, t } = props;
  if (users.length === 0) return <p className="text-sm text-muted">{t('users.none')}</p>;
  return (
    <DataTable>
      <caption className="sr-only">{t('users.title')}</caption>
      <thead>
        <tr className="border-b border-line">
          <th scope="col">{t('users.name')}</th>
          <th scope="col">{t('users.username')}</th>
          <th scope="col">{t('users.source')}</th>
          <th scope="col">{t('users.status')}</th>
        </tr>
      </thead>
      <tbody>
        {users.map((user) => (
          <UserRow key={user.id} user={user} canManage={props.canManage} t={t} />
        ))}
      </tbody>
    </DataTable>
  );
}
