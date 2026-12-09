// Identity and sign-in (T-345): the `identity.*` settings (AD connection, admin OTP, AD sync
// interval) with links to the shared setting editor, and the write-only AD bind password. The API
// tests an AD connection from Keycloak before storing it and applies active values to Keycloak.
import { formatNumber, type Locale, type Translate } from '@lavin/i18n';
import { Bidi, Table, type Column } from '@lavin/ui';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import { settingLabel, type Setting } from '../../../../features/settings/value.ts';
import { SecretRotate } from '../../../../features/system/SecretRotate.tsx';
import { apiFetch, requireSession } from '../../../../lib/session.ts';
import { getLocale, getT } from '../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';
const BIND_PASSWORD = 'identity.ldap_bind_password';

function settingColumns(t: Translate, locale: Locale): Column<Setting>[] {
  return [
    {
      key: 'label',
      header: t('settings.list.name'),
      cell: (setting) => (
        <a className="text-brand-700 underline" href={`/admin/settings/${setting.key}`}>
          {settingLabel(setting, locale)}
        </a>
      ),
    },
    {
      key: 'key',
      header: t('settings.list.key'),
      cell: (setting) => <Bidi dir="ltr">{setting.key}</Bidi>,
    },
    {
      key: 'version',
      header: t('settings.history.version'),
      align: 'end',
      cell: (setting) => formatNumber(setting.version, locale),
    },
  ];
}

function BindPassword({ fingerprint, t }: { fingerprint: string | null; t: Translate }) {
  return (
    <section aria-labelledby="bind-password" className="flex flex-col gap-2">
      <h2 id="bind-password" className="font-semibold">
        {t('identity.password.title')}
      </h2>
      <p className="text-sm text-muted">{t('identity.password.hint')}</p>
      <p className="text-sm">
        {fingerprint ? (
          t('identity.password.fingerprint', { fingerprint })
        ) : (
          <span className="text-muted">{t('identity.password.unset')}</span>
        )}
      </p>
      <SecretRotate name={BIND_PASSWORD} />
    </section>
  );
}

export default async function IdentityPage() {
  const [locale, t] = await Promise.all([getLocale(), getT()]);
  const session = await requireSession('/admin/identity');
  const [settings, secrets] = await Promise.all([
    apiFetch(session, '/admin/settings?namespace=identity'),
    apiFetch(session, '/admin/secrets'),
  ]);
  if (settings.status === 403) return <Forbidden title="identity.title" />;
  if (!settings.ok) throw new Error(`identity settings: ${settings.status}`);
  const rows = (await settings.json()) as Setting[];
  // Only admins who may rotate secrets see (and set) the bind password.
  const stored = secrets.ok
    ? ((await secrets.json()) as { items: { name: string; fingerprint: string }[] }).items
    : null;
  const fingerprint = stored?.find((item) => item.name === BIND_PASSWORD)?.fingerprint ?? null;
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <h1 className="text-xl font-semibold">{t('identity.title')}</h1>
      <p className="text-sm text-muted">{t('identity.hint')}</p>
      <Table
        caption={t('identity.settings')}
        rows={rows}
        rowKey={(setting) => setting.key}
        columns={settingColumns(t, locale)}
        locale={locale}
      />
      {stored ? <BindPassword fingerprint={fingerprint} t={t} /> : null}
    </main>
  );
}
