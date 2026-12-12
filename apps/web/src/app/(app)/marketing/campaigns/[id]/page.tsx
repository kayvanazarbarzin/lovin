// One campaign (T-326): stage and approval (decisions on its open cards, history), touchpoints with
// UTM and short links, lead forms and the segment picker with its audience preview. Steps follow
// the caller's grants (hints); the API decides. Out of scope reads as not found, like the API.
// While `feature.marketing.attribution` is on, its credited revenue per channel (T-506); while
// `feature.marketing.experiments` is on, its A/B experiments (T-511).
import { notFound } from 'next/navigation';
import {
  pickModel,
  type AttributionReport,
} from '../../../../../features/marketing/attribution-model.ts';
import { CampaignAttribution } from '../../../../../features/marketing/CampaignAttribution.tsx';
import { loadCampaignPage } from '../../../../../features/marketing/campaign-data.ts';
import type { Experiment } from '../../../../../features/marketing/experiment-model.ts';
import { ExperimentsPanel } from '../../../../../features/marketing/ExperimentsPanel.tsx';
import type { Campaign } from '../../../../../features/marketing/campaign-model.ts';
import { CampaignView } from '../../../../../features/marketing/CampaignView.tsx';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { UUID } from '../../../../../lib/api-call.ts';
import type { Session } from '../../../../../lib/auth/store.ts';
import { getLocale, getT } from '../../../../../lib/locale.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows } from '../../../../../lib/navigation.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

/** The campaign's credits under the model; null while the flag is off or out of scope. */
async function loadCredits(session: Session, id: string, model: string) {
  const query = `model=${model}&campaign_id=${id}`;
  const response = await apiFetch(session, `/reports/marketing/attribution?${query}`);
  return response.ok ? ((await response.json()) as AttributionReport) : null;
}

/** The campaign's experiments; null while the flag is off. */
async function loadExperiments(session: Session, id: string) {
  const response = await apiFetch(session, `/campaigns/${id}/experiments`);
  return response.ok ? ((await response.json()) as { items: Experiment[] }).items : null;
}

async function loadCampaign(session: Session, id: string) {
  const response = await apiFetch(session, `/campaigns/${id}`);
  if (response.status === 403) return 'forbidden' as const;
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`campaign: ${response.status}`);
  return (await response.json()) as Campaign;
}

export default async function CampaignPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ model?: string }>;
}) {
  const { id } = await props.params;
  if (!UUID.test(id)) notFound();
  const session = await requireSession(`/marketing/campaigns/${id}`);
  const campaign = await loadCampaign(session, id);
  if (campaign === 'forbidden') return <Forbidden title="marketing.title" />;
  const me = await loadMe();
  const permissions = me?.permissions ?? {};
  const model = pickModel((await props.searchParams).model, true);
  const [data, t, locale, experiments, credits] = await Promise.all([
    loadCampaignPage(session, campaign, permissions),
    getT(),
    getLocale(),
    loadExperiments(session, id),
    allows(permissions, 'marketing.analytics.view') ? loadCredits(session, id, model) : null,
  ]);
  const canEdit = Boolean(permissions['marketing.campaign.edit']);
  return (
    <main className="flex flex-col gap-6 p-6">
      <CampaignView campaign={campaign} data={data} userId={me?.id ?? ''} canEdit={canEdit} />
      {experiments ? (
        <ExperimentsPanel
          campaignId={campaign.id}
          experiments={experiments}
          touchpoints={data.touchpoints}
          forms={data.forms}
          canEdit={canEdit}
        />
      ) : null}
      {credits ? (
        <CampaignAttribution report={credits} model={model} t={t} locale={locale} />
      ) : null}
    </main>
  );
}
