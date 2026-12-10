// AD group → role mappings (T-347): the API answers only a tenant-wide `iam.group.map` grant.
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { GroupMappings } from '../../../../../features/users/GroupMappings.tsx';
import type { GroupMappingsView } from '../../../../../features/users/model.ts';
import { getT } from '../../../../../lib/locale.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';
import { userNames } from '../actions.ts';

export const dynamic = 'force-dynamic';

export default async function GroupMappingsPage() {
  const t = await getT();
  const session = await requireSession('/admin/users/groups');
  const response = await apiFetch(session, '/admin/group-mappings');
  if (response.status === 403) return <Forbidden title="groups.title" />;
  if (!response.ok) throw new Error(`group mappings: ${response.status}`);
  const view = (await response.json()) as GroupMappingsView;
  const names = await userNames(view.pending.map((request) => request.requested_by));
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <a href="/admin/users" className="text-sm text-brand-700 underline">
          {t('users.back')}
        </a>
        <h1 className="text-xl font-semibold">{t('groups.title')}</h1>
        <p className="text-sm text-muted">{t('groups.intro')}</p>
      </header>
      <GroupMappings view={view} names={names} />
    </main>
  );
}
