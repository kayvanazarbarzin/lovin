'use client';
import {
  formatDate,
  formatNumber,
  type Locale,
  type MessageKey,
  type Translate,
} from '@lavin/i18n';
import { Bidi, Button, Table, type Column } from '@lavin/ui';
import { useState, useTransition, type ReactNode } from 'react';
import { approveVersion, rollbackTo } from '../../app/(app)/admin/settings/actions.ts';
import { settled } from '../../lib/settled.ts';
import { OutcomeLine } from './OutcomeLine.tsx';
import type { ActionOutcome } from './outcome.ts';
import { displayValue, type SettingVersion, type VersionStatus } from './value.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

const STATUS: Record<VersionStatus, MessageKey> = {
  draft: 'settings.status.draft',
  testing: 'settings.status.testing',
  pending_approval: 'settings.status.pending_approval',
  active: 'settings.status.active',
  superseded: 'settings.status.superseded',
  failed: 'settings.status.failed',
  rolled_back: 'settings.status.rolled_back',
};

interface Props {
  settingKey: string;
  entries: SettingVersion[];
  canChange: boolean;
  canApprove: boolean;
  /** Author names by profile id (T-346); an unknown author shows the start of the id. */
  names?: Readonly<Record<string, string>>;
}
type Act = (action: () => Promise<ActionOutcome>) => void;

function VersionAction(
  props: Omit<Props, 'entries'> & { entry: SettingVersion; act: Act; pending: boolean },
) {
  const t = useT();
  const { entry, settingKey, act, pending } = props;
  if (entry.status === 'pending_approval' && props.canApprove) {
    const label = t('settings.action.approve', { version: entry.version });
    const approve = () => act(() => approveVersion(settingKey, entry.version));
    return (
      <Button size="sm" disabled={pending} aria-label={label} onClick={approve}>
        {t('settings.action.approveShort')}
      </Button>
    );
  }
  if (!entry.activated_at || entry.status === 'active' || !props.canChange) return null;
  const label = t('settings.action.rollback', { version: entry.version });
  const rollback = () => act(() => rollbackTo(settingKey, entry.version));
  return (
    <Button size="sm" variant="secondary" disabled={pending} aria-label={label} onClick={rollback}>
      {t('settings.action.rollbackShort')}
    </Button>
  );
}

function columns(
  actions: (entry: SettingVersion) => ReactNode,
  t: Translate,
  locale: Locale,
  names: Readonly<Record<string, string>>,
): Column<SettingVersion>[] {
  const when = (iso: string | null) =>
    iso ? formatDate(new Date(iso), { withTime: true, locale }) : '—';
  return [
    {
      key: 'version',
      header: t('settings.history.version'),
      align: 'end',
      cell: (e) => formatNumber(e.version, locale),
    },
    { key: 'status', header: t('settings.history.status'), cell: (e) => t(STATUS[e.status]) },
    {
      key: 'value',
      header: t('settings.history.value'),
      cell: (e) => <Bidi>{displayValue(e.value)}</Bidi>,
    },
    { key: 'created', header: t('settings.history.created'), cell: (e) => when(e.created_at) },
    {
      key: 'actor',
      header: t('settings.history.actor'),
      cell: (e) =>
        names[e.actor_id] ? (
          <bdi>{names[e.actor_id]}</bdi>
        ) : (
          <Bidi dir="ltr">{e.actor_id.slice(0, 8)}</Bidi>
        ),
    },
    {
      key: 'activated',
      header: t('settings.history.activated'),
      cell: (e) => when(e.activated_at),
    },
    { key: 'actions', header: t('settings.history.actions'), cell: actions },
  ];
}

/** Version history, newest first, with second approval and rollback where the user may act. */
export function SettingHistory({ entries, names = {}, ...rights }: Props) {
  const t = useT();
  const locale = useLocale();
  const [outcome, setOutcome] = useState<ActionOutcome>();
  const [pending, startTransition] = useTransition();
  const act: Act = (action) => startTransition(async () => setOutcome(await settled(action())));
  const actions = (entry: SettingVersion) => (
    <VersionAction {...rights} entry={entry} act={act} pending={pending} />
  );
  return (
    <section aria-labelledby="history-title" className="flex flex-col gap-3">
      <h2 id="history-title">{t('settings.history.title')}</h2>
      <Table
        caption={t('settings.history.title')}
        rows={entries}
        rowKey={(entry) => String(entry.version)}
        columns={columns(actions, t, locale, names)}
        locale={locale}
      />
      <OutcomeLine outcome={outcome} />
    </section>
  );
}
