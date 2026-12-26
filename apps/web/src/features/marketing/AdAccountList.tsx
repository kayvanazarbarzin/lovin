'use client';
// Ad accounts of the ads page (T-505): each with its platform, UTM source, ad sets (and their
// campaign), the platform's CSV template to download and, for editors, the daily-report import.
// An import is all or nothing; its row problems are listed as row and column.
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { importAdFigures } from '../../app/(app)/marketing/ads/actions.ts';
import { settled } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { templateHref, type AdAccount, type PlatformTemplate } from './ads-model.ts';
import { marketingProblemText } from './problems.ts';

interface Props {
  accounts: AdAccount[];
  templates: PlatformTemplate[];
  campaigns: { id: string; name: string }[];
  canEdit: boolean;
}

/** The chosen file, its upload and what the API answered (row problems as `/rows/<n>/<col>`). */
function useImport(account: AdAccount) {
  const t = useT();
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [notice, setNotice] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!file) return;
    setBusy(true);
    const outcome = await settled(importAdFigures(account.id, await file.text()));
    setBusy(false);
    const refused = 'errors' in outcome ? (outcome.errors ?? []) : [];
    setErrors(refused.map((item) => `${item.path} ${item.message}`));
    if (!outcome.ok) return setNotice(marketingProblemText(outcome, t));
    setNotice(t('ads.import.done', { rows: outcome.value.rows, changed: outcome.value.changed }));
    router.refresh();
  };
  return { file, setFile, notice, errors, busy, send };
}

const RowErrors = ({ errors }: { errors: string[] }) =>
  errors.length ? (
    <ul className="w-full list-disc ps-5 text-sm" dir="ltr">
      {errors.map((error) => (
        <li key={error}>{error}</li>
      ))}
    </ul>
  ) : null;

function ImportForm({ account }: { account: AdAccount }) {
  const t = useT();
  const inputId = useId();
  const { file, setFile, notice, errors, busy, send } = useImport(account);
  return (
    <form
      aria-label={t('ads.import.label', { name: account.name })}
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={inputId} className="text-sm font-medium">
          {t('ads.import.file')}
        </label>
        <input
          id={inputId}
          type="file"
          accept=".csv,text/csv"
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        />
      </div>
      <Button type="submit" variant="secondary" disabled={busy || !file}>
        {t('ads.import.submit')}
      </Button>
      <p role="status" aria-live="polite">
        {notice}
      </p>
      <RowErrors errors={errors} />
    </form>
  );
}

function AccountItem(props: Props & { account: AdAccount }) {
  const t = useT();
  const { account } = props;
  const template = props.templates.find((item) => item.platform === account.platform);
  const campaignName = (id: string) => props.campaigns.find((item) => item.id === id)?.name ?? id;
  return (
    <li className="flex flex-col gap-2 rounded-control border border-line bg-surface p-3">
      <p>
        <span className="font-semibold" dir="auto">
          {account.name}
        </span>{' '}
        · {t(`ads.platform.${account.platform}`)} · <span dir="ltr">{account.external_id}</span> ·{' '}
        {t('ads.account.channel', { source: account.utm_source })}
      </p>
      {account.ad_sets.length ? (
        <ul className="list-disc ps-5 text-sm">
          {account.ad_sets.map((set) => (
            <li key={set.id}>
              <span dir="auto">{set.name}</span> (<bdi dir="ltr">{set.external_id}</bdi>):{' '}
              <span dir="auto">{campaignName(set.campaign_id)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm">{t('ads.set.none')}</p>
      )}
      {template ? (
        <a
          className="text-sm text-brand-700 underline"
          href={templateHref(template.template)}
          download={`${account.platform}-template.csv`}
        >
          {t('ads.template.download')}
        </a>
      ) : null}
      {props.canEdit ? <ImportForm account={account} /> : null}
    </li>
  );
}

export function AdAccountList(props: Props) {
  const t = useT();
  if (!props.accounts.length) return <p className="text-sm">{t('ads.account.none')}</p>;
  return (
    <ul className="flex flex-col gap-3">
      {props.accounts.map((account) => (
        <AccountItem key={account.id} {...props} account={account} />
      ))}
    </ul>
  );
}
