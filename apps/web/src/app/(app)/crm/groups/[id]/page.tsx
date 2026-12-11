// One customer group (T-537): its editor for `crm.group.manage` (otherwise its rule is not
// shown), and its accounts as far as the user may see them, with hand includes and excludes. The
// page shows when the worker has not applied the current version yet.
import { recordOptions } from '../../../../../features/crm/load.ts';
import { loadGroup, loadMembers, ruleLists } from '../../../../../features/crm/group-load.ts';
import { DeleteGroup, GroupEditor } from '../../../../../features/crm/GroupEditor.tsx';
import { GroupMembers } from '../../../../../features/crm/GroupMembers.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../../lib/api-call.ts';
import { getLocale, getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows } from '../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function GroupPage(props: { params: Promise<{ id: string }> }) {
  const [t, locale, { id }] = await Promise.all([getT(), getLocale(), props.params]);
  const session = await requireSession(`/crm/groups/${id}`);
  const group = UUID.test(id) ? await loadGroup(session, id) : null;
  if (!group) return <Forbidden title="crm.groups.title" />;
  const permissions = (await loadMe())?.permissions ?? {};
  const canManage = allows(permissions, 'crm.group.manage');
  const [members, excluded, lists, accounts] = await Promise.all([
    loadMembers(session, id, 'member'),
    group.kind === 'mixed' ? loadMembers(session, id, 'excluded') : [],
    canManage ? ruleLists(session, t, locale) : null,
    canManage && group.kind !== 'rule' ? recordOptions(session, 'accounts') : [],
  ]);
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <a href="/crm/groups" className="text-sm text-brand-700 underline">
          {t('crm.groups.back')}
        </a>
        <h1 className="text-xl font-semibold">{group.name}</h1>
        <p className="text-sm text-muted">{t(`crm.group.kind.${group.kind}`)}</p>
      </header>
      {lists ? <GroupEditor key={group.version} group={group} lists={lists} /> : null}
      {canManage ? <DeleteGroup group={group} /> : null}
      <GroupMembers
        group={group}
        members={members}
        excluded={excluded}
        accounts={accounts}
        canManage={canManage}
      />
    </main>
  );
}
