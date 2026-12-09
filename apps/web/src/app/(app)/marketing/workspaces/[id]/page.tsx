// One marketing workspace (T-326): its goal and period, its campaigns in the caller's scope and,
// for holders of `marketing.campaign.create`, a new-campaign form. Out of scope reads as not found.
import { notFound } from 'next/navigation';
import type { Campaign, Workspace } from '../../../../../features/marketing/campaign-model.ts';
import { CampaignsView } from '../../../../../features/marketing/CampaignsView.tsx';
import { PeriodText } from '../../../../../features/marketing/PeriodText.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../../lib/api-call.ts';
import { getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function WorkspacePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const t = await getT();
  const session = await requireSession(`/marketing/workspaces/${id}`);
  const response = await apiFetch(session, `/marketing/workspaces/${id}`);
  if (response.status === 403) return <Forbidden title="marketing.title" />;
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`workspace: ${response.status}`);
  const workspace = (await response.json()) as Workspace;
  const [list, me] = await Promise.all([
    apiFetch(session, `/campaigns?workspace_id=${id}`),
    loadMe(),
  ]);
  if (!list.ok) throw new Error(`campaigns: ${list.status}`);
  const campaigns = ((await list.json()) as { items: Campaign[] }).items;
  return (
    <main className="flex flex-col gap-4 p-6">
      <nav aria-label={t('marketing.breadcrumb')}>
        <a href="/marketing" className="text-sm text-brand-700 underline">
          {t('marketing.title')}
        </a>
      </nav>
      <h1 className="text-xl font-semibold" dir="auto">
        {workspace.name}
      </h1>
      <PeriodText item={workspace} />
      {[workspace.goal, workspace.market].filter(Boolean).map((text) => (
        <p key={text} dir="auto">
          {text}
        </p>
      ))}
      <CampaignsView
        workspaceId={workspace.id}
        campaigns={campaigns}
        canCreate={Boolean(me?.permissions['marketing.campaign.create'])}
      />
    </main>
  );
}
