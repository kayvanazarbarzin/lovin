'use client';
// Batch production (T-323, PRD CNT-010): the ideas ticked in the table become one draft each for the
// chosen campaign and format. The API checks the ideas, their brands and the campaign.
import type { MessageKey } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useState } from 'react';
import { draftsFromIdeas } from '../../app/(app)/content/ideas/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { SelectField } from '../shell/SelectField.tsx';
import { useT } from '../shell/LocaleProvider.tsx';
import { FORMATS } from './draft-model.ts';

export interface Campaign {
  id: string;
  name: string;
}
interface BatchProps {
  selected: string[];
  campaigns: Campaign[];
  onDone: () => void;
}
type Notice = { tone: 'ok' | 'error'; text: string; drafts?: boolean } | null;

const PROBLEMS: Record<string, MessageKey> = { UNKNOWN_CAMPAIGN: 'idea.batch.unknownCampaign' };

function NoticeLine({ notice }: { notice: Notice }) {
  const t = useT();
  return (
    <p role={notice?.tone === 'error' ? 'alert' : 'status'} data-testid="batch-notice">
      {notice?.text}{' '}
      {notice?.drafts ? (
        <a href="/content/drafts" className="text-brand-700 underline">
          {t('idea.batch.openDrafts')}
        </a>
      ) : null}
    </p>
  );
}

function useBatch({ selected, campaigns, onDone }: BatchProps) {
  const t = useT();
  const [campaignId, setCampaignId] = useState(campaigns[0]?.id ?? '');
  const [format, setFormat] = useState<string>('caption');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const submit = async () => {
    setBusy(true);
    const outcome = await settled(draftsFromIdeas({ campaignId, format, ideaIds: selected }));
    setBusy(false);
    if (!outcome.ok) return setNotice({ tone: 'error', text: t(problemKey(PROBLEMS, outcome)) });
    const count = outcome.value.items.length;
    setNotice({ tone: 'ok', text: t('idea.batch.done', { count }), drafts: true });
    onDone();
  };
  return { campaignId, setCampaignId, format, setFormat, busy, notice, submit };
}

export function IdeaBatch(props: BatchProps) {
  const t = useT();
  const batch = useBatch(props);
  const { campaigns, selected } = props;
  return (
    <section
      aria-labelledby="idea-batch"
      className="flex flex-col gap-2 rounded-control border border-line bg-surface p-3"
    >
      <h2 id="idea-batch">{t('idea.batch.title')}</h2>
      <p className="text-sm text-muted">{t('idea.batch.hint')}</p>
      {campaigns.length === 0 ? <p className="text-sm">{t('idea.batch.noCampaigns')}</p> : null}
      <div className="flex flex-wrap items-end gap-3">
        <SelectField
          label={t('idea.batch.campaign')}
          value={batch.campaignId}
          options={campaigns.map((campaign) => ({ value: campaign.id, label: campaign.name }))}
          onChange={batch.setCampaignId}
        />
        <SelectField
          label={t('idea.batch.format')}
          value={batch.format}
          options={FORMATS.map((item) => ({ value: item, label: t(`draft.formats.${item}`) }))}
          onChange={batch.setFormat}
        />
        <Button
          disabled={batch.busy || !batch.campaignId || selected.length === 0}
          onClick={() => void batch.submit()}
        >
          {t('idea.batch.submit')}
        </Button>
        <span className="text-sm">{t('idea.batch.selected', { count: selected.length })}</span>
      </div>
      <NoticeLine notice={batch.notice} />
    </section>
  );
}
