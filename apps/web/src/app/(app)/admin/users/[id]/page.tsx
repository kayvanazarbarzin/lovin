// One user's roles (T-346): the API answers only a tenant-wide `iam.role.manage` grant; a user of
// another tenant is not found.
import { Bidi } from '@lavin/ui';
import { notFound } from 'next/navigation';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import type { RolesView } from '../../../../../features/users/model.ts';
import { RoleEditor } from '../../../../../features/users/RoleEditor.tsx';
import { UUID } from '../../../../../lib/api-call.ts';
import { getT } from '../../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';
import { userNames } from '../actions.ts';

export const dynamic = 'force-dynamic';

export default async function UserRolesPage({ params }: { params: Promise<{ id: string }> }) {
  const t = await getT();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const session = await requireSession(`/admin/users/${id}`);
  const response = await apiFetch(session, `/admin/users/${id}/roles`);
  if (response.status === 404) notFound();
  if (response.status === 403) return <Forbidden title="users.title" />;
  if (!response.ok) throw new Error(`user roles: ${response.status}`);
  const view = (await response.json()) as RolesView;
  const requesterId = view.pending?.requested_by;
  const names = requesterId ? await userNames([requesterId]) : {};
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <a href="/admin/users" className="text-sm text-brand-700 underline">
          {t('users.back')}
        </a>
        <h1 className="text-xl font-semibold">
          <bdi>{view.user.display_name}</bdi>
        </h1>
        <Bidi dir="ltr">{view.user.username}</Bidi>
        <p className="text-sm text-muted">{t('users.rolesHint')}</p>
      </header>
      <RoleEditor
        view={view}
        requester={(requesterId && names[requesterId]) || requesterId || ''}
      />
    </main>
  );
}
