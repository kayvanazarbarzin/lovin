'use client';
// One campaign's page (T-326): header with the submit step, approval decisions and history,
// touchpoints (UTM, short links, segment picker) and lead forms. Every change reloads the page
// from the server, which holds the only truth.
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { submitCampaign } from '../../app/(app)/marketing/actions.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { ApprovalPanel } from './ApprovalPanel.tsx';
import type { CampaignPageData } from './campaign-data.ts';
import { canSubmit, type Campaign } from './campaign-model.ts';
import { useAction } from './FormShell.tsx';
import { LeadFormsPanel } from './LeadFormsPanel.tsx';
import { PeriodText } from './PeriodText.tsx';
import { StatusBadge } from './StatusBadge.tsx';
import { TouchpointsPanel } from './TouchpointsPanel.tsx';

export interface CampaignViewProps {
  campaign: Campaign;
  data: CampaignPageData;
  userId: string;
  canEdit: boolean;
}

function SubmitStep({ campaign, onDone }: { campaign: Campaign; onDone: () => void }) {
  const t = useT();
  const action = useAction();
  const submit = () => action.run(() => submitCampaign(campaign.id, campaign.version), onDone);
  return (
    <div className="flex flex-col gap-1">
      <Button type="button" disabled={action.busy} onClick={() => void submit()}>
        {t('marketing.campaign.submit')}
      </Button>
      <p role="status" aria-live="polite">
        {action.notice}
      </p>
    </div>
  );
}

function Breadcrumb({ campaign }: { campaign: Campaign }) {
  const t = useT();
  return (
    <nav aria-label={t('marketing.breadcrumb')} className="flex gap-2 text-sm">
      <a href="/marketing" className="text-brand-700 underline">
        {t('marketing.title')}
      </a>
      <span aria-hidden="true">/</span>
      <a
        href={`/marketing/workspaces/${campaign.workspace_id}`}
        className="text-brand-700 underline"
      >
        {t('marketing.workspace.back')}
      </a>
    </nav>
  );
}

function Header({
  campaign,
  canEdit,
  onDone,
}: {
  campaign: Campaign;
  canEdit: boolean;
  onDone: () => void;
}) {
  return (
    <header className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold" dir="auto">
          {campaign.name}
        </h1>
        <StatusBadge status={campaign.status} />
      </div>
      <PeriodText item={campaign} />
      {campaign.objective ? <p dir="auto">{campaign.objective}</p> : null}
      {canEdit && canSubmit(campaign.status) ? (
        <SubmitStep campaign={campaign} onDone={onDone} />
      ) : null}
    </header>
  );
}

export function CampaignView({ campaign, data, userId, canEdit }: CampaignViewProps) {
  const router = useRouter();
  const refresh = () => router.refresh();
  return (
    <>
      <Breadcrumb campaign={campaign} />
      <Header campaign={campaign} canEdit={canEdit} onDone={refresh} />
      <ApprovalPanel
        decisions={data.decisions}
        steps={data.steps}
        userId={userId}
        onDone={refresh}
      />
      <TouchpointsPanel campaign={campaign} data={data} canEdit={canEdit} onDone={refresh} />
      <LeadFormsPanel
        campaignId={campaign.id}
        forms={data.forms}
        canEdit={canEdit}
        onDone={refresh}
      />
    </>
  );
}
