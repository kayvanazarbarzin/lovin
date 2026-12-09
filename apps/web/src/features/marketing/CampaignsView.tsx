'use client';
// Campaigns of one workspace (T-326): a new-campaign form (name, objective, Jalali period, budget)
// for holders of `marketing.campaign.create` and the campaigns in scope with their stage.
import { Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { createCampaign } from '../../app/(app)/marketing/actions.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import type { Campaign, CampaignForm } from './campaign-model.ts';
import { FormShell, useAction } from './FormShell.tsx';
import { PeriodFields } from './PeriodFields.tsx';
import { PeriodText } from './PeriodText.tsx';
import { StatusBadge } from './StatusBadge.tsx';

export interface CampaignsViewProps {
  workspaceId: string;
  campaigns: Campaign[];
  canCreate: boolean;
}

const blank = (workspaceId: string): CampaignForm => ({
  workspace_id: workspaceId,
  name: '',
  objective: '',
  starts_at: '',
  ends_at: '',
  budget: '',
});

function NewCampaign({ workspaceId }: { workspaceId: string }) {
  const t = useT();
  const router = useRouter();
  const [form, setForm] = useState(() => blank(workspaceId));
  const action = useAction();
  const set = (key: keyof CampaignForm, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));
  const save = () =>
    action.run(
      () => createCampaign(form),
      (campaign) => router.push(`/marketing/campaigns/${campaign.id}`),
    );
  return (
    <FormShell
      label={t('marketing.campaign.new')}
      submit={t('marketing.campaign.create')}
      busy={action.busy}
      notice={action.notice}
      onSubmit={() => void save()}
    >
      <PeriodFields form={form} set={set} nameLabel="marketing.campaign.name" />
      <Input
        label={t('marketing.campaign.objective')}
        maxLength={2000}
        value={form.objective}
        onChange={(event) => set('objective', event.target.value)}
      />
    </FormShell>
  );
}

export function CampaignsView(props: CampaignsViewProps) {
  const t = useT();
  return (
    <section className="flex flex-col gap-4" aria-labelledby="campaigns-heading">
      <h2 id="campaigns-heading" className="text-lg font-semibold">
        {t('marketing.campaign.list')}
      </h2>
      {props.canCreate ? <NewCampaign workspaceId={props.workspaceId} /> : null}
      {props.campaigns.length === 0 ? (
        <p>{t('marketing.campaign.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={t('marketing.campaign.list')}>
          {props.campaigns.map((campaign) => (
            <li
              key={campaign.id}
              className="flex flex-col gap-1 rounded-control border border-line p-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={`/marketing/campaigns/${campaign.id}`}
                  className="font-semibold text-brand-700 underline"
                  dir="auto"
                >
                  {campaign.name}
                </a>
                <StatusBadge status={campaign.status} />
              </div>
              <PeriodText item={campaign} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
