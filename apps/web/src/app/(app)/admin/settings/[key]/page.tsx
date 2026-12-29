// One setting: editor generated from its definition, plus version history with approve/rollback.
import { CATALOG, changePermissions } from '@lavin/settings';
import { Bidi } from '@lavin/ui';
import { notFound } from 'next/navigation';
import {
  ASSIGNMENT_KEY,
  assignmentChoices,
} from '../../../../../features/settings/assignment-load.ts';
import { SettingEditor } from '../../../../../features/settings/SettingEditor.tsx';
import { SettingHistory } from '../../../../../features/settings/SettingHistory.tsx';
import {
  settingLabel,
  type Setting,
  type SettingVersion,
} from '../../../../../features/settings/value.ts';
import type { Session } from '../../../../../lib/auth/store.ts';
import { loadMe } from '../../../../../lib/me.ts';
import { allows } from '../../../../../lib/navigation.ts';
import { apiFetch, requireSession } from '../../../../../lib/session.ts';
import { userNames } from '../../users/actions.ts';
import { getLocale, getT } from '../../../../../lib/locale.ts';

export const dynamic = 'force-dynamic';
const KEY = /^[a-z_]+(\.[a-z0-9_]+)+$/;
/** Settings that hold a channel account id: picked from the accounts of that provider (T-341). */
const ACCOUNT_SETTINGS: Record<string, string> = {
  'notify.email_account': 'email',
  'notify.bale_account': 'bale',
};

async function accountChoices(session: Session, key: string) {
  const provider = ACCOUNT_SETTINGS[key];
  if (!provider) return undefined;
  const response = await apiFetch(session, '/channels/accounts');
  if (!response.ok) return undefined;
  const accounts = (await response.json()) as {
    id: string;
    provider: string;
    display_name: string;
  }[];
  return accounts
    .filter((account) => account.provider === provider)
    .map((account) => ({ value: account.id, label: account.display_name }));
}

/** What the setting's editor picks from, by key; nothing for most settings. */
async function editorChoices(session: Session, key: string, canListGroups: boolean) {
  const [choices, assignment] = await Promise.all([
    accountChoices(session, key),
    key === ASSIGNMENT_KEY ? assignmentChoices(session, canListGroups) : undefined,
  ]);
  return { ...(choices ? { choices } : {}), ...(assignment ? { assignment } : {}) };
}

/** The setting and its history, or the problem key to show; unknown keys end in notFound(). */
async function loadSetting(session: Session, key: string) {
  const namespace = key.split('.')[0] ?? '';
  const [list, versions] = await Promise.all([
    apiFetch(session, `/admin/settings?namespace=${namespace}`),
    apiFetch(session, `/admin/settings/${key}/versions`),
  ]);
  if (list.status === 404 || versions.status === 404) notFound();
  if (!list.ok || !versions.ok) {
    const forbidden = list.status === 403 || versions.status === 403;
    return { problem: forbidden ? ('common.forbidden' as const) : ('common.error' as const) };
  }
  const setting = ((await list.json()) as Setting[]).find((item) => item.key === key);
  if (!setting) notFound();
  return { setting, entries: (await versions.json()) as SettingVersion[] };
}

/** As the API checks it: for the AI settings the AI admin's own permission is enough (T-628). */
function neededToChange(key: string) {
  const definition = CATALOG.find((item) => item.key === key);
  return definition ? changePermissions(definition) : ['admin.settings.change'];
}

const Problem = ({ text }: { text: string }) => (
  <main className="p-6">
    <p role="alert" className="text-danger-600">
      {text}
    </p>
  </main>
);

export default async function SettingPage({ params }: { params: Promise<{ key: string }> }) {
  const [locale, t] = await Promise.all([getLocale(), getT()]);
  const { key } = await params;
  const session = await requireSession(`/admin/settings/${key}`);
  if (!KEY.test(key)) notFound();
  const [loaded, me] = await Promise.all([loadSetting(session, key), loadMe()]);
  if ('problem' in loaded) return <Problem text={t(loaded.problem)} />;
  const { setting, entries } = loaded;
  const permissions = me?.permissions ?? {};
  const [names, extras] = await Promise.all([
    userNames(entries.map((entry) => entry.actor_id)),
    editorChoices(session, key, !!permissions['crm.group.view']),
  ]);
  const canChange = neededToChange(key).every((one) => allows(permissions, one, 'tenant'));
  const canApprove = allows(permissions, 'admin.settings.approve', 'tenant');
  return (
    <main className="flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <a href="/admin/settings" className="text-sm text-brand-700 underline">
          {t('settings.back')}
        </a>
        <h1>{settingLabel(setting, locale)}</h1>
        {locale === 'fa' ? (
          <p className="text-sm text-muted">
            <Bidi dir="ltr">{key}</Bidi>
          </p>
        ) : null}
      </header>
      <SettingEditor
        key={setting.version}
        setting={{ ...setting, ...extras }}
        canChange={canChange}
      />
      <SettingHistory settingKey={key} {...{ entries, names, canChange, canApprove }} />
    </main>
  );
}
