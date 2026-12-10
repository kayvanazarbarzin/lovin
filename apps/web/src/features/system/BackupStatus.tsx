// The backup part of the system page (T-413): whether scheduled backups are on, the target folder
// and, per kind, the last success and the last run. Server component; data from GET /admin/system.
import { formatDate, type Locale, type Translate } from '@lavin/i18n';
import { Bidi, Table, type Column } from '@lavin/ui';

export interface BackupKind {
  kind: 'database' | 'files';
  last_success_at: string | null;
  last_run: {
    status: 'running' | 'succeeded' | 'failed';
    type: 'full' | 'incr' | 'snapshot';
    started_at: string;
    finished_at: string | null;
  } | null;
}
export interface BackupView {
  enabled: boolean;
  target: string;
  kinds: BackupKind[];
}

const STATUS_CLASS = {
  running: 'text-muted',
  succeeded: 'text-success-600',
  failed: 'text-danger-600',
};

function columns(t: Translate, locale: Locale): Column<BackupKind>[] {
  const when = (at: string) => formatDate(new Date(at), { locale, withTime: true });
  return [
    {
      key: 'kind',
      header: t('system.backup.kind'),
      cell: (row) => t(`system.backup.kind.${row.kind}`),
    },
    {
      key: 'success',
      header: t('system.backup.lastSuccess'),
      cell: (row) => (row.last_success_at ? when(row.last_success_at) : t('system.backup.never')),
    },
    {
      key: 'run',
      header: t('system.backup.lastRun'),
      cell: (row) =>
        row.last_run ? (
          <span className={STATUS_CLASS[row.last_run.status]}>
            {t(`system.backup.status.${row.last_run.status}`)} ·{' '}
            {t(`system.backup.type.${row.last_run.type}`)} · {when(row.last_run.started_at)}
          </span>
        ) : (
          '—'
        ),
    },
  ];
}

export function BackupStatus({
  view,
  t,
  locale,
}: {
  view: BackupView;
  t: Translate;
  locale: Locale;
}) {
  return (
    <section aria-labelledby="backup" className="flex flex-col gap-2">
      <h2 id="backup" className="font-semibold">
        {t('system.backup.title')}
      </h2>
      {view.enabled ? (
        <p className="text-sm text-muted">
          {t('system.backup.target')} <Bidi dir="ltr">{view.target}</Bidi>
        </p>
      ) : (
        <p className="text-muted">{t('system.backup.off')}</p>
      )}
      <Table
        caption={t('system.backup.title')}
        rows={view.kinds}
        rowKey={(row) => row.kind}
        columns={columns(t, locale)}
        locale={locale}
      />
    </section>
  );
}
