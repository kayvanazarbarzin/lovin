// The business-unit tree with each unit's teams (T-348); each name opens its members.
import type { Translate } from '@lavin/i18n';
import type { OrganizationView } from './model.ts';

const LINK = 'text-brand-700 underline';

function Count({ count, t }: { count: number; t: Translate }) {
  return <span className="text-sm text-muted"> · {t('organization.memberCount', { count })}</span>;
}

export function UnitTree(props: { view: OrganizationView; parentId: string | null; t: Translate }) {
  const { view, t } = props;
  const units = view.business_units.filter((unit) => unit.parent_id === props.parentId);
  if (units.length === 0) {
    return props.parentId ? null : <p className="text-sm text-muted">{t('organization.none')}</p>;
  }
  return (
    <ul className="flex flex-col gap-2 ps-4">
      {units.map((unit) => (
        <li key={unit.id}>
          <a href={`/admin/organization/units/${unit.id}`} className={`font-medium ${LINK}`}>
            <bdi>{unit.name}</bdi>
          </a>
          <Count count={unit.members} t={t} />
          <ul className="flex flex-col gap-1 ps-6 text-sm">
            {view.teams
              .filter((team) => team.business_unit_id === unit.id)
              .map((team) => (
                <li key={team.id}>
                  {t('organization.team')}:{' '}
                  <a href={`/admin/organization/teams/${team.id}`} className={LINK}>
                    <bdi>{team.name}</bdi>
                  </a>
                  <Count count={team.members} t={t} />
                </li>
              ))}
          </ul>
          <UnitTree view={view} parentId={unit.id} t={t} />
        </li>
      ))}
    </ul>
  );
}
