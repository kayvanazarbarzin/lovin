// Customer groups (T-537): the tenant's groups with their kind and the members the user may see;
// "new group" follows `crm.group.manage`. A group whose new version the worker has not applied
// yet says so.
import type { Locale, Translate } from '@lavin/i18n';
import { loadGroups } from '../../../../features/crm/group-load.ts';
import type { CustomerGroup } from '../../../../features/crm/group-model.ts';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getLocale, getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { allows } from '../../../../lib/navigation.ts';
import { requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

function GroupTable(props: { groups: CustomerGroup[]; t: Translate; locale: Locale }) {
  const { groups, t } = props;
  const count = new Intl.NumberFormat(props.locale);
  return (
    <table className="w-full text-sm">
      <caption className="text-start font-semibold">{t('crm.groups.title')}</caption>
      <thead>
        <tr className="border-b border-line">
          <th className="p-2 text-start">{t('crm.group.name')}</th>
          <th className="p-2 text-start">{t('crm.group.kind')}</th>
          <th className="p-2 text-start">{t('crm.groups.members')}</th>
          <th className="p-2 text-start">{t('crm.groups.status')}</th>
        </tr>
      </thead>
      <tbody>
        {groups.map((group) => (
          <tr key={group.id} className="border-b border-line">
            <td className="p-2">
              <a href={`/crm/groups/${group.id}`} className="text-brand-700 underline">
                {group.name}
              </a>
            </td>
            <td className="p-2">{t(`crm.group.kind.${group.kind}`)}</td>
            <td className="p-2">{count.format(group.members ?? 0)}</td>
            <td className="p-2">
              {group.membership_current ? t('crm.group.current') : t('crm.group.updating')}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default async function GroupsPage() {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const session = await requireSession('/crm/groups');
  const [me, groups] = await Promise.all([loadMe(), loadGroups(session)]);
  if (!groups) return <Forbidden title="crm.groups.title" />;
  const canManage = allows(me?.permissions ?? {}, 'crm.group.manage');
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">{t('crm.groups.title')}</h1>
        {canManage ? (
          <a href="/crm/groups/new" className="text-brand-700 underline">
            {t('crm.groups.new')}
          </a>
        ) : null}
      </header>
      {groups.length ? (
        <GroupTable groups={groups} t={t} locale={locale} />
      ) : (
        <p className="text-sm">{t('crm.groups.empty')}</p>
      )}
    </main>
  );
}
