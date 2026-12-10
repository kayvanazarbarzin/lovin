// System status (T-351): health and version of each component, settings waiting for a restart, the
// public base URL check, the last backup results (T-413), the named secrets (fingerprint only,
// write-only rotation) and the operations runbooks (T-419).
import { formatDate, type Locale, type MessageKey, type Translate } from '@lavin/i18n';
import { Bidi, Table, type Column } from '@lavin/ui';
import Link from 'next/link';
import { BackupStatus, type BackupView } from '../../../../features/system/BackupStatus.tsx';
import { RUNBOOKS, runbookTitle } from '../../../../features/system/runbooks.ts';
import { SecretRotate } from '../../../../features/system/SecretRotate.tsx';
import { apiFetch, requireSession } from '../../../../lib/session.ts';
import { getLocale, getT } from '../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';

interface ComponentRow {
  name: string;
  kind: 'app' | 'gateway' | 'engine';
  status: 'up' | 'down' | 'off';
  version: string | null;
}
interface SystemView {
  checked_at: string;
  components: ComponentRow[];
  pending_restart: { key: string; label_fa: string; version: number; activated_at: string }[];
  public_base_url: { value: string | null; web_url: string; differs: boolean };
  backup: BackupView;
}
interface SecretRow {
  name: string;
  fingerprint: string;
  rotated_at: string;
}

const STATUS_CLASS = { up: 'text-success-600', down: 'text-danger-600', off: 'text-muted' };

function componentColumns(t: Translate): Column<ComponentRow>[] {
  return [
    {
      key: 'name',
      header: t('system.components.name'),
      cell: (row) => t(`system.component.${row.name}` as MessageKey),
    },
    {
      key: 'status',
      header: t('system.components.status'),
      cell: (row) => (
        <span className={STATUS_CLASS[row.status]}>{t(`system.status.${row.status}`)}</span>
      ),
    },
    {
      key: 'version',
      header: t('system.components.version'),
      cell: (row) => <Bidi dir="ltr">{row.version ?? '—'}</Bidi>,
    },
  ];
}

function secretColumns(t: Translate, locale: Locale): Column<SecretRow>[] {
  return [
    {
      key: 'name',
      header: t('system.secrets.name'),
      cell: (row) => <Bidi dir="ltr">{row.name}</Bidi>,
    },
    {
      key: 'fingerprint',
      header: t('system.secrets.fingerprint'),
      cell: (row) => <Bidi dir="ltr">{row.fingerprint}</Bidi>,
    },
    {
      key: 'rotated',
      header: t('system.secrets.rotatedAt'),
      cell: (row) => formatDate(new Date(row.rotated_at), { locale, withTime: true }),
    },
    {
      key: 'rotate',
      header: t('system.secrets.rotate'),
      cell: (row) => <SecretRotate name={row.name} />,
    },
  ];
}

function PendingRestart({ view, t, locale }: { view: SystemView; t: Translate; locale: Locale }) {
  return (
    <section aria-labelledby="pending-restart" className="flex flex-col gap-2">
      <h2 id="pending-restart" className="font-semibold">
        {t('system.restart.title')}
      </h2>
      {view.pending_restart.length === 0 ? (
        <p className="text-muted">{t('system.restart.none')}</p>
      ) : (
        <ul className="list-disc ps-6">
          {view.pending_restart.map((row) => (
            <li key={row.key}>
              {row.label_fa} (<Bidi dir="ltr">{row.key}</Bidi>) —{' '}
              {formatDate(new Date(row.activated_at), { locale, withTime: true })}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function BaseUrlWarning({ view, t }: { view: SystemView; t: Translate }) {
  const base = view.public_base_url;
  if (!base.differs || !base.value) return null;
  return (
    <p role="alert" className="rounded-control border border-danger-600 bg-subtle p-3">
      {t('system.baseUrl.differs', { value: base.value, web: base.web_url })}
    </p>
  );
}

async function load<T>(session: Awaited<ReturnType<typeof requireSession>>, path: string) {
  const response = await apiFetch(session, path).catch(() => null);
  return {
    data: response?.ok ? ((await response.json()) as T) : null,
    status: response?.status ?? 0,
  };
}

function Problem({ status, t }: { status: number; t: Translate }) {
  return (
    <p role="alert" className="text-danger-600">
      {t(status === 403 ? 'common.forbidden' : 'common.error')}
    </p>
  );
}

interface SecretsProps {
  loaded: { data: { items: SecretRow[] } | null; status: number };
  t: Translate;
  locale: Locale;
}

function Secrets({ loaded, t, locale }: SecretsProps) {
  return (
    <section aria-labelledby="secrets" className="flex flex-col gap-2">
      <h2 id="secrets" className="font-semibold">
        {t('system.secrets.title')}
      </h2>
      <p className="text-sm text-muted">{t('system.secrets.hint')}</p>
      {loaded.data ? (
        <Table
          caption={t('system.secrets.title')}
          rows={loaded.data.items}
          rowKey={(row) => row.name}
          columns={secretColumns(t, locale)}
          locale={locale}
        />
      ) : (
        <Problem status={loaded.status} t={t} />
      )}
    </section>
  );
}

function Runbooks({ t }: { t: Translate }) {
  return (
    <section aria-labelledby="runbooks" className="flex flex-col gap-2">
      <h2 id="runbooks" className="font-semibold">
        {t('system.runbooks.title')}
      </h2>
      <p className="text-sm text-muted">{t('system.runbooks.hint')}</p>
      <ul className="list-disc ps-6">
        {RUNBOOKS.map((slug) => (
          <li key={slug}>
            <Link href={`/admin/system/runbooks/${slug}`} className="underline">
              {t(runbookTitle(slug))}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default async function SystemPage() {
  const [locale, t] = await Promise.all([getLocale(), getT()]);
  const session = await requireSession('/admin/system');
  const [system, secrets] = await Promise.all([
    load<SystemView>(session, '/admin/system'),
    load<{ items: SecretRow[] }>(session, '/admin/secrets'),
  ]);
  const view = system.data;
  return (
    <main className="flex flex-col gap-6 p-6">
      <h1 className="text-xl font-semibold">{t('system.title')}</h1>
      {view ? (
        <>
          <BaseUrlWarning view={view} t={t} />
          <Table
            caption={t('system.components.title')}
            rows={view.components}
            rowKey={(row) => row.name}
            columns={componentColumns(t)}
            locale={locale}
          />
          <PendingRestart view={view} t={t} locale={locale} />
          <BackupStatus view={view.backup} t={t} locale={locale} />
        </>
      ) : (
        <Problem status={system.status} t={t} />
      )}
      <Secrets loaded={secrets} t={t} locale={locale} />
      <Runbooks t={t} />
    </main>
  );
}
