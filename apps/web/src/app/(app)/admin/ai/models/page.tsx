// AI model settings (T-310): which model serves each purpose, and every `ai.*` setting with a link
// to the shared setting editor (versions, second approval for critical ones, rollback). Changing
// takes `ai.model.configure` alone for the five settings of the AI admin (T-628), and for the service
// addresses `admin.settings.change` + `admin.integrations.manage`; the API checks. The EVAL `judge`
// purpose (T-404) uses the chat model until an admin picks one; the row says so.
import { formatNumber, type Locale, type Translate } from '@lavin/i18n';
import { Bidi, Table, type Column } from '@lavin/ui';
import { Forbidden } from '../../../../../features/shell/Forbidden.tsx';
import { settingLabel, type Setting } from '../../../../../features/settings/value.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';
import { getLocale, getT } from '../../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';
type Choice = { purpose: string; provider: string; model: string; inherited?: boolean };

function choicesOf(settings: Setting[]): Choice[] {
  const value = settings.find((setting) => setting.key === 'ai.models')?.value;
  if (typeof value !== 'object' || value === null) return [];
  const choices: Choice[] = Object.entries(
    value as Record<string, { provider?: string; model?: string }>,
  ).map(([purpose, choice]) => ({
    purpose,
    provider: choice.provider ?? '',
    model: choice.model ?? '',
  }));
  const chat = choices.find((choice) => choice.purpose === 'chat');
  if (chat && !choices.some((choice) => choice.purpose === 'judge'))
    choices.push({ ...chat, purpose: 'judge', inherited: true });
  return choices;
}

const modelColumns = (t: Translate): Column<Choice>[] => [
  {
    key: 'purpose',
    header: t('ai.models.purpose'),
    cell: (row) => <Bidi dir="ltr">{row.purpose}</Bidi>,
  },
  {
    key: 'provider',
    header: t('ai.models.provider'),
    cell: (row) => <Bidi dir="ltr">{row.provider}</Bidi>,
  },
  {
    key: 'model',
    header: t('ai.models.model'),
    cell: (row) => (
      <>
        <Bidi dir="ltr">{row.model}</Bidi>
        {row.inherited ? (
          <span className="ms-2 text-xs text-muted">{t('ai.models.judgeInherited')}</span>
        ) : null}
      </>
    ),
  },
];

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

export default async function AiModelsPage() {
  const [locale, t] = await Promise.all([getLocale(), getT()]);
  const session = await requireSession('/admin/ai/models');
  const response = await apiFetch(session, '/admin/settings?namespace=ai');
  if (response.status === 403) return <Forbidden title="ai.models.title" />;
  if (!response.ok) throw new Error(`ai settings: ${response.status}`);
  const settings = (await response.json()) as Setting[];
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <h1>{t('ai.models.title')}</h1>
      <p className="text-sm text-muted">{t('ai.models.hint')}</p>
      <Table
        caption={t('ai.models.current')}
        rows={choicesOf(settings)}
        rowKey={(row) => row.purpose}
        columns={modelColumns(t)}
        locale={locale}
      />
      <h2>{t('ai.models.settings')}</h2>
      <Table
        caption={t('ai.models.settings')}
        rows={settings}
        rowKey={(setting) => setting.key}
        columns={settingColumns(t, locale)}
        locale={locale}
      />
    </main>
  );
}
