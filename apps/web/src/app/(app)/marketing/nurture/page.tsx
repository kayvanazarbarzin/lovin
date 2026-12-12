// Nurture programs (T-515, MKT-011): the programs of the units the user may see — status, current
// version and enrolments — and, for editors, a new program built in the step editor. While
// `feature.marketing.nurture` is off the page says so.
import type { Brand } from '../../../../features/content/brand-model.ts';
import { NurtureEditor } from '../../../../features/marketing/NurtureEditor.tsx';
import { NurtureList } from '../../../../features/marketing/NurturePrograms.tsx';
import { channelAccounts } from '../../../../features/marketing/nurture-data.ts';
import type { NurtureProgram } from '../../../../features/marketing/nurture-model.ts';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import type { Session } from '../../../../lib/auth/store.ts';
import { getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { allows } from '../../../../lib/navigation.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

async function units(session: Session) {
  const response = await apiFetch(session, '/brands');
  if (!response.ok) return [];
  const brands = ((await response.json()) as { items: Brand[] }).items;
  return brands.map((brand) => ({ id: brand.business_unit_id, name: brand.name }));
}

export default async function NurturePage() {
  const t = await getT();
  const session = await requireSession('/marketing/nurture');
  const permissions = (await loadMe())?.permissions ?? {};
  if (!allows(permissions, 'marketing.campaign.view')) return <Forbidden title="nurture.title" />;
  const response = await apiFetch(session, '/marketing/nurture-programs');
  const canEdit = allows(permissions, 'marketing.campaign.edit');
  const programs = response.ok
    ? ((await response.json()) as { items: NurtureProgram[] }).items
    : null;
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <h1 className="text-xl font-semibold">{t('nurture.title')}</h1>
      {programs ? (
        <>
          <NurtureList programs={programs} t={t} />
          {canEdit ? (
            <NurtureEditor accounts={await channelAccounts(session)} units={await units(session)} />
          ) : null}
        </>
      ) : (
        <p role="status">{t(response.status === 404 ? 'nurture.disabled' : 'common.error')}</p>
      )}
    </main>
  );
}
