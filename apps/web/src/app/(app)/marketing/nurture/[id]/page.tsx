// One nurture program (T-515): status (activate / pause), current version and enrolments, and the
// step editor that publishes a new version — enrolments already running keep theirs.
import { notFound } from 'next/navigation';
import { NurtureEditor } from '../../../../../features/marketing/NurtureEditor.tsx';
import { channelAccounts } from '../../../../../features/marketing/nurture-data.ts';
import type { NurtureProgram } from '../../../../../features/marketing/nurture-model.ts';
import { NurtureSummary } from '../../../../../features/marketing/NurturePrograms.tsx';
import { NurtureStatus } from '../../../../../features/marketing/NurtureStatus.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../../lib/api-call.ts';
import { getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows } from '../../../../../lib/navigation.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function NurtureProgramPage(props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  if (!UUID.test(id)) notFound();
  const t = await getT();
  const session = await requireSession(`/marketing/nurture/${id}`);
  const permissions = (await loadMe())?.permissions ?? {};
  if (!allows(permissions, 'marketing.campaign.view')) return <Forbidden title="nurture.title" />;
  const response = await apiFetch(session, `/marketing/nurture-programs/${id}`);
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`nurture program: ${response.status}`);
  const program = (await response.json()) as NurtureProgram;
  const canEdit = allows(permissions, 'marketing.campaign.edit');
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <h1 className="text-xl font-semibold" dir="auto">
        {program.name}
      </h1>
      <p className="text-sm">
        <NurtureSummary program={program} t={t} />
      </p>
      {canEdit ? <NurtureStatus id={program.id} status={program.status} /> : null}
      <section className="flex flex-col gap-3" aria-labelledby="nurture-steps">
        <h2 id="nurture-steps" className="text-lg font-semibold">
          {t('nurture.steps')}
        </h2>
        <p className="text-sm">{t('nurture.versionNote')}</p>
        {canEdit ? (
          <NurtureEditor
            accounts={await channelAccounts(session)}
            programId={program.id}
            steps={program.steps}
          />
        ) : null}
      </section>
    </main>
  );
}
