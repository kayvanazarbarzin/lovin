'use client';
// PBX connections list with live status (refreshed every 5 s), per-row test/enable/disable, and
// the add/edit form or the extension mapping of the chosen row.
import { formatNumber, translator, type Locale } from '@lavin/i18n';
import { Bidi, Button, Table, type Column } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';
import { switchConnection, testConnection } from '../../app/(app)/admin/cti/actions.ts';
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

function columns(actions: RowActions, locale: Locale): Column<Connection>[] {
  const t = translator(locale);
  return [
    { key: 'name', header: t('cti.admin.column.name'), cell: (row) => row.name },
    {
      key: 'endpoint',
      header: t('cti.admin.column.endpoint'),
      cell: (row) => <Bidi dir="ltr">{`${row.host}:${row.port}`}</Bidi>,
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
      key: 'actions',
      header: t('cti.admin.column.actions'),
      cell: (row) => <Actions connection={row} actions={actions} />,
    },
  ];
}

function PanelView({ panel, connections }: { panel: Panel; connections: Connection[] }) {
  if (!panel) return null;
  if (panel.kind === 'new') return <ConnectionForm />;
  const connection = connections.find((item) => item.id === panel.id);
  if (!connection) return null;
  if (panel.kind === 'extensions') return <ExtensionsEditor connectionId={connection.id} />;
  return <ConnectionForm key={connection.id} connection={connection} />;
}

export function ConnectionsAdmin({ connections }: { connections: Connection[] }) {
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
    startTransition(async () => setOutcome(await action()));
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
        columns={columns(actions, locale)}
        locale={locale}
      />
      <PanelView panel={panel} connections={connections} />
    </div>
  );
}
