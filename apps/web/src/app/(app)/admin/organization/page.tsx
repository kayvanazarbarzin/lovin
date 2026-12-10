// Organization structure and work calendars (T-348): the API answers only a tenant-wide
// `iam.user.read`; units, teams and calendars change with `admin.settings.change`.
import type { Translate } from '@lavin/i18n';
import { CalendarEditor } from '../../../../features/organization/CalendarEditor.tsx';
import {
  WEEKDAY,
  weekOrder,
  type OrganizationView,
} from '../../../../features/organization/model.ts';
import { StructureForms } from '../../../../features/organization/StructureForms.tsx';
import { UnitTree } from '../../../../features/organization/UnitTree.tsx';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { allows } from '../../../../lib/navigation.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

function Calendars({
  view,
  canEdit,
  t,
}: {
  view: OrganizationView;
  canEdit: boolean;
  t: Translate;
}) {
  const first = WEEKDAY[weekOrder(view.week_start)[0] ?? 6] ?? 'organization.weekday.6';
  return (
    <section aria-labelledby="calendars-title" className="flex flex-col gap-3">
      <h2 id="calendars-title" className="text-lg font-semibold">
        {t('organization.calendars')}
      </h2>
      <p className="text-sm text-muted">{t('organization.calendarsHint')}</p>
      <p className="text-sm">
        {t('organization.weekStart', { day: t(first) })} ·{' '}
        <a href="/admin/settings/org.week_start" className="text-brand-700 underline">
          {t('organization.weekStartLink')}
        </a>
      </p>
      {view.calendars.map((calendar) => (
        <CalendarEditor
          key={`${calendar.id}:${calendar.version}`}
          calendar={calendar}
          zone={view.time_zone}
          weekStart={view.week_start}
          canEdit={canEdit}
        />
      ))}
      {canEdit ? (
        <CalendarEditor calendar={null} zone={view.time_zone} weekStart={view.week_start} canEdit />
      ) : null}
    </section>
  );
}

export default async function OrganizationPage() {
  const t = await getT();
  const session = await requireSession('/admin/organization');
  const [response, me] = await Promise.all([apiFetch(session, '/admin/organization'), loadMe()]);
  if (response.status === 403) return <Forbidden title="organization.title" />;
  if (!response.ok) throw new Error(`organization: ${response.status}`);
  const view = (await response.json()) as OrganizationView;
  const canEdit = allows(me?.permissions ?? {}, 'admin.settings.change', 'tenant');
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">{t('organization.title')}</h1>
        <p className="text-sm text-muted">{t('organization.intro')}</p>
      </header>
      <section aria-labelledby="units-title" className="flex flex-col gap-3">
        <h2 id="units-title" className="text-lg font-semibold">
          {t('organization.units')}
        </h2>
        <UnitTree view={view} parentId={null} t={t} />
        {canEdit ? <StructureForms units={view.business_units} /> : null}
      </section>
      <Calendars view={view} canEdit={canEdit} t={t} />
    </main>
  );
}
