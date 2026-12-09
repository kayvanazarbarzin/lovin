'use client';
// Touchpoints of a campaign (T-326): each with its UTM and short links, and for editors the
// new-touchpoint form. Once the campaign is sent for approval the API refuses changes
// (CAMPAIGN_LOCKED), and the refusal is shown as text.
import { useT } from '../shell/LocaleProvider.tsx';
import type { CampaignPageData } from './campaign-data.ts';
import type { Campaign } from './campaign-model.ts';
import { TouchpointForm } from './TouchpointForm.tsx';
import { TouchpointItem } from './TouchpointItem.tsx';

export interface TouchpointsPanelProps {
  campaign: Campaign;
  data: CampaignPageData;
  canEdit: boolean;
  onDone: () => void;
}

export function TouchpointsPanel({ campaign, data, canEdit, onDone }: TouchpointsPanelProps) {
  const t = useT();
  return (
    <section className="flex flex-col gap-3" aria-labelledby="touchpoints-heading">
      <h2 id="touchpoints-heading" className="text-lg font-semibold">
        {t('marketing.touchpoint.list')}
      </h2>
      {data.touchpoints.length === 0 ? (
        <p>{t('marketing.touchpoint.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={t('marketing.touchpoint.list')}>
          {data.touchpoints.map((touchpoint) => (
            <TouchpointItem
              key={touchpoint.id}
              campaignId={campaign.id}
              touchpoint={touchpoint}
              links={data.links.filter((link) => link.touchpoint_id === touchpoint.id)}
              names={data}
              canEdit={canEdit}
              onDone={onDone}
            />
          ))}
        </ul>
      )}
      {canEdit ? <TouchpointForm campaignId={campaign.id} data={data} onDone={onDone} /> : null}
    </section>
  );
}
