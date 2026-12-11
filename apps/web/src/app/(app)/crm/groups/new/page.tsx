// A new customer group (T-537); only with `crm.group.manage` (the API checks again).
import { ruleLists } from '../../../../../features/crm/group-load.ts';
import { GroupEditor } from '../../../../../features/crm/GroupEditor.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows } from '../../../../../lib/navigation.ts';
import { requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function NewGroupPage() {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession('/crm/groups/new');
  const me = await loadMe();
  if (!allows(me?.permissions ?? {}, 'crm.group.manage'))
    return <Forbidden title="crm.groups.new" />;
  const lists = await ruleLists(session, t, locale);
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <a href="/crm/groups" className="text-sm text-brand-700 underline">
          {t('crm.groups.back')}
        </a>
        <h1 className="text-xl font-semibold">{t('crm.groups.new')}</h1>
      </header>
      <GroupEditor lists={lists} />
    </main>
  );
}
