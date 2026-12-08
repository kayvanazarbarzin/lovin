'use client';
// Channel accounts list (T-341): provider, name, mode, status, health, active/pending version,
// verified capabilities, webhook URL and credential fingerprint; for holders of
// `channels.account.configure` the add/edit form, test and rollback panels. The API decides.
import { formatNumber, translator, type Locale, type MessageKey } from '@lavin/i18n';
import { Bidi, Button, Table, type Column } from '@lavin/ui';
import { useState, type ReactNode } from 'react';
import { AccountForm } from './AccountForm.tsx';
import { RollbackPanel, TestPanel } from './AccountPanels.tsx';
import {
  accountOutcomeMessage,
  verifiedCapabilities,
  type AccountOutcome,
  type ChannelAccount,
} from './account-model.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

type Panel = { kind: 'new' } | { kind: 'edit' | 'test' | 'rollback'; id: string } | null;

function Actions({ account, open }: { account: ChannelAccount; open: (panel: Panel) => void }) {
  const t = useT();
  const id = account.id;
  const editable = account.provider !== 'rubika' && account.provider !== 'webchat';
  return (
    <div className="flex flex-wrap gap-2">
      {editable ? (
        <Button size="sm" variant="secondary" onClick={() => open({ kind: 'edit', id })}>
          {t('channels.admin.edit')}
        </Button>
      ) : null}
      {account.pending_version ? (
        <Button size="sm" onClick={() => open({ kind: 'test', id })}>
          {t('channels.admin.test')}
        </Button>
      ) : null}
      {account.version > 1 ? (
        <Button size="sm" variant="secondary" onClick={() => open({ kind: 'rollback', id })}>
          {t('channels.admin.rollback')}
        </Button>
      ) : null}
    </div>
  );
}

const ltr = (text: string | undefined | null) => <Bidi dir="ltr">{text || '—'}</Bidi>;

function cells(locale: Locale): [string, (row: ChannelAccount) => ReactNode][] {
  const t = translator(locale);
  const version = (value: number | null) => (value ? formatNumber(value, locale) : '—');
  return [
    ['provider', (row) => t(`channels.provider.${row.provider}`)],
    ['name', (row) => <bdi>{row.display_name}</bdi>],
    ['mode', (row) => t(`channels.mode.${row.mode}`)],
    [
      'status',
      (row) => (
        <span data-testid="channel-status">
          {row.version > 0 ? t(`channels.status.${row.status}`) : t('channels.admin.notActive')}
          {' · '}
          {t(`channels.health.${row.health}`)}
        </span>
      ),
    ],
    ['version', (row) => version(row.version)],
    ['pending', (row) => version(row.pending_version)],
    ['capabilities', (row) => ltr(verifiedCapabilities(row).join(', '))],
    ['webhook', (row) => ltr(row.webhook_url)],
    ['fingerprint', (row) => ltr(row.credential_fingerprint)],
  ];
}

function columns(open: ((panel: Panel) => void) | null, locale: Locale): Column<ChannelAccount>[] {
  const t = translator(locale);
  const list: Column<ChannelAccount>[] = cells(locale).map(([key, cell]) => ({
    key,
    header: t(`channels.admin.column.${key}` as MessageKey),
    cell,
  }));
  if (!open) return list;
  const actions = { key: 'actions', header: t('channels.admin.column.actions') };
  return [...list, { ...actions, cell: (row) => <Actions account={row} open={open} /> }];
}

interface PanelViewProps {
  panel: Panel;
  accounts: ChannelAccount[];
  onDone: (outcome: AccountOutcome) => void;
}

function PanelView({ panel, accounts, onDone }: PanelViewProps) {
  if (!panel) return null;
  if (panel.kind === 'new') return <AccountForm />;
  const account = accounts.find((item) => item.id === panel.id);
  if (!account) return null;
  if (panel.kind === 'test')
    return <TestPanel key={account.id} account={account} onDone={onDone} />;
  if (panel.kind === 'rollback')
    return <RollbackPanel key={account.id} account={account} onDone={onDone} />;
  return <AccountForm key={account.id} account={account} />;
}

export function AccountsAdmin(props: { accounts: ChannelAccount[]; canConfigure: boolean }) {
  const t = useT();
  const locale = useLocale();
  const [panel, setPanel] = useState<Panel>(null);
  const [outcome, setOutcome] = useState<AccountOutcome>();
  return (
    <div className="flex flex-col gap-4">
      {props.canConfigure ? (
        <div>
          <Button onClick={() => setPanel({ kind: 'new' })}>{t('channels.admin.add')}</Button>
        </div>
      ) : null}
      <p
        role="status"
        data-testid="channel-outcome"
        className={outcome?.ok === false ? 'text-danger-600' : 'text-success-600'}
      >
        {outcome ? accountOutcomeMessage(outcome, t) : null}
      </p>
      {props.accounts.length === 0 ? (
        <p>{t('channels.admin.empty')}</p>
      ) : (
        <Table
          caption={t('channels.admin.title')}
          rows={props.accounts}
          rowKey={(row) => row.id}
          columns={columns(props.canConfigure ? setPanel : null, locale)}
          locale={locale}
        />
      )}
      <PanelView panel={panel} accounts={props.accounts} onDone={setOutcome} />
    </div>
  );
}
