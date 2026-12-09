// One campaign (T-326): stage and approval (decisions on its open cards, history), touchpoints with
// UTM and short links, lead forms and the segment picker with its audience preview. Steps follow
// the caller's grants (hints); the API decides. Out of scope reads as not found, like the API.
import { notFound } from 'next/navigation';
import { loadCampaignPage } from '../../../../../features/marketing/campaign-data.ts';
import type { Campaign } from '../../../../../features/marketing/campaign-model.ts';
import { CampaignView } from '../../../../../features/marketing/CampaignView.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../../lib/api-call.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function CampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const session = await requireSession(`/marketing/campaigns/${id}`);
  const response = await apiFetch(session, `/campaigns/${id}`);
  if (response.status === 403) return <Forbidden title="marketing.title" />;
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`campaign: ${response.status}`);
  const campaign = (await response.json()) as Campaign;
  const me = await loadMe();
  const permissions = me?.permissions ?? {};
  const data = await loadCampaignPage(session, campaign, permissions);
  return (
    <main className="flex flex-col gap-6 p-6">
      <CampaignView
        campaign={campaign}
        data={data}
        userId={me?.id ?? ''}
        canEdit={Boolean(permissions['marketing.campaign.edit'])}
      />
    </main>
  );
}
