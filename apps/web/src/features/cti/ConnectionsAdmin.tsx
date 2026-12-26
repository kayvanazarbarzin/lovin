'use client';
// PBX connections list with live status (refreshed every 5 s), per-row test/enable/disable, and
// the add/edit form or the extension mapping of the chosen row. T-552: a plugin connection shows
// its plugin instead of an address, and the capabilities its last passed test verified.
import { formatNumber, type Locale, type Translate } from '@lavin/i18n';
import { Bidi, Button, Table, type Column } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';
import { switchConnection, testConnection } from '../../app/(app)/admin/cti/actions.ts';
import { settled } from '../../lib/settled.ts';
import type { AdapterPlugin } from '../channels/account-model.ts';
import { ConnectionForm } from './ConnectionForm.tsx';
import { ctiOutcomeMessage, type Connection, type CtiOutcome } from './connection-model.ts';
import { ExtensionsEditor } from './ExtensionsEditor.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

type Panel = { kind: 'new' } | { kind: 'edit' | 'extensions'; id: string } | null;

interface RowActions {
  pending: boolean;
  run: (action: () => Promise<CtiOutcome>) => void;
  open: (panel: Panel) => void;
}

function Actions({ connection, actions }: { connection: Connection; actions: RowActions }) {
  const t = useT();
  const { pending, run, open } = actions;
  const id = connection.id;
  const enabled = connection.status !== 'disabled';
  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="secondary" onClick={() => open({ kind: 'edit', id })}>
        {t('cti.admin.edit')}
      </Button>
      {connection.pending_version ? (
        <Button size="sm" disabled={pending} onClick={() => run(() => testConnection(id))}>
          {t('cti.admin.test')}
        </Button>
      ) : null}
      {connection.version > 0 ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={pending}
          onClick={() => run(() => switchConnection(id, !enabled))}
        >
          {t(enabled ? 'cti.admin.disable' : 'cti.admin.enable')}
        </Button>
      ) : null}
      <Button size="sm" variant="secondary" onClick={() => open({ kind: 'extensions', id })}>
        {t('cti.admin.extensions')}
      </Button>
    </div>
  );
}

function Endpoint({ connection }: { connection: Connection }) {
  const t = useT();
  const address = <Bidi dir="ltr">{`${connection.host}:${connection.port}`}</Bidi>;
  if (connection.driver === 'grandstream_ucm')
    return (
      <>
        {t('cti.driver.ucm')} · {address}
      </>
    );
  if (!connection.plugin_id) return address;
  return (
    <>
      {t('cti.driver.plugin')} · <Bidi dir="ltr">{connection.plugin_id}</Bidi>
    </>
  );
}

function columns(actions: RowActions, t: Translate, locale: Locale): Column<Connection>[] {
  return [
    { key: 'name', header: t('cti.admin.column.name'), cell: (row) => row.name },
    {
      key: 'endpoint',
      header: t('cti.admin.column.endpoint'),
      cell: (row) => <Endpoint connection={row} />,
    },
    {
      key: 'status',
      header: t('cti.admin.column.status'),
      cell: (row) => <span data-status={row.status}>{t(`cti.status.${row.status}`)}</span>,
    },
    {
      key: 'version',
      header: t('cti.admin.column.version'),
      cell: (row) =>
        row.version > 0 ? formatNumber(row.version, locale) : t('cti.admin.notActive'),
    },
    {
      key: 'pending',
      header: t('cti.admin.column.pending'),
      cell: (row) => (row.pending_version ? formatNumber(row.pending_version, locale) : '—'),
    },
    {
      key: 'capabilities',
      header: t('cti.admin.column.capabilities'),
      cell: (row) => <Bidi dir="ltr">{row.capabilities?.join(', ') || '—'}</Bidi>,
    },
    {
      key: 'actions',
      header: t('cti.admin.column.actions'),
      cell: (row) => <Actions connection={row} actions={actions} />,
    },
  ];
}

interface PanelViewProps {
  panel: Panel;
  connections: Connection[];
  plugins: AdapterPlugin[];
}

function PanelView({ panel, connections, plugins }: PanelViewProps) {
  if (!panel) return null;
  if (panel.kind === 'new') return <ConnectionForm plugins={plugins} />;
  const connection = connections.find((item) => item.id === panel.id);
  if (!connection) return null;
  if (panel.kind === 'extensions') return <ExtensionsEditor connectionId={connection.id} />;
  return <ConnectionForm key={connection.id} connection={connection} plugins={plugins} />;
}

interface ConnectionsAdminProps {
  connections: Connection[];
  plugins: AdapterPlugin[];
}

export function ConnectionsAdmin({ connections, plugins }: ConnectionsAdminProps) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const [panel, setPanel] = useState<Panel>(null);
  const [outcome, setOutcome] = useState<CtiOutcome>();
  const [pending, startTransition] = useTransition();
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), 5_000);
    return () => clearInterval(timer);
  }, [router]);
  const run = (action: () => Promise<CtiOutcome>) =>
    startTransition(async () => setOutcome(await settled(action())));
  const actions = { pending, run, open: setPanel };
  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button onClick={() => setPanel({ kind: 'new' })}>{t('cti.admin.add')}</Button>
      </div>
      <p
        role="status"
        data-testid="cti-outcome"
        className={outcome?.ok === false ? 'text-danger-600' : 'text-success-600'}
      >
        {outcome ? ctiOutcomeMessage(outcome, t) : null}
      </p>
      <Table
        caption={t('cti.admin.title')}
        rows={connections}
        rowKey={(row) => row.id}
        columns={columns(actions, t, locale)}
        locale={locale}
      />
      <PanelView panel={panel} connections={connections} plugins={plugins} />
    </div>
  );
}
