// Admin settings overview, generated from the API's setting definitions and grouped by namespace.
import { formatNumber, type Locale, type Translate } from '@lavin/i18n';
import { Bidi, Table, type Column } from '@lavin/ui';
import { displayValue, settingLabel, type Setting } from '../../../../features/settings/value.ts';
import { loadMe } from '../../../../lib/me.ts';
import { apiFetch, requireSession } from '../../../../lib/session.ts';
import { getLocale, getT } from '../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';

function groups(settings: Setting[]): [string, Setting[]][] {
  const byNamespace = new Map<string, Setting[]>();
  for (const setting of settings) {
    const namespace = setting.key.split('.')[0] ?? '';
    byNamespace.set(namespace, [...(byNamespace.get(namespace) ?? []), setting]);
  }
  return [...byNamespace];
}

function columns(t: Translate, locale: Locale): Column<Setting>[] {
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
      key: 'value',
      header: t('settings.list.value'),
      cell: (setting) => <Bidi>{displayValue(setting.value, 40)}</Bidi>,
    },
    {
      key: 'version',
      header: t('settings.history.version'),
      align: 'end',
      cell: (setting) => formatNumber(setting.version, locale),
    },
  ];
}

interface TableProps {
  namespace: string;
  settings: Setting[];
  t: Translate;
  locale: Locale;
}

function SettingsTable({ namespace, settings, t, locale }: TableProps) {
  return (
    <section aria-labelledby={`ns-${namespace}`} className="flex flex-col gap-2">
      <h2 id={`ns-${namespace}`} className="font-semibold">
        <bdi dir="ltr">{namespace}</bdi>
      </h2>
      <Table
        caption={namespace}
        rows={settings}
        rowKey={(item) => item.key}
        columns={columns(t, locale)}
        locale={locale}
      />
    </section>
  );
}

export default async function SettingsPage() {
  const [locale, t] = await Promise.all([getLocale(), getT()]);
  const session = await requireSession('/admin/settings');
  const me = await loadMe();
  const response = await apiFetch(session, '/admin/settings').catch(() => null);
  const settings = response?.ok ? ((await response.json()) as Setting[]) : null;
  return (
    <main className="flex flex-col gap-6 p-6">
      <h1 className="text-xl font-semibold">{t('settings.title')}</h1>
      {me?.permissions['bpm.definition.design'] && (
        <a className="text-brand-700 underline" href="/admin/settings/discounts">
          {t('discount.title')}
        </a>
      )}
      {settings ? (
        groups(settings).map(([namespace, items]) => (
          <SettingsTable
            key={namespace}
            namespace={namespace}
            settings={items}
            t={t}
            locale={locale}
          />
        ))
      ) : (
        <p role="alert" className="text-danger-600">
          {t(response?.status === 403 ? 'common.forbidden' : 'common.error')}
        </p>
      )}
    </main>
  );
}
