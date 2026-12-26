'use client';
// Test and rollback panels of one channel account (T-341). The test runs the pending version with
// an optional recipient (verifies `text`) and bot channel (verifies `channel_post`) and shows each
// check; a pass activates the version. Rollback re-activates an earlier tested version. A plugin
// account's test (T-552) takes no target: it checks the plugin's health and capabilities.
import { Button, Input } from '@lavin/ui';
import { useState, useTransition } from 'react';
import { rollbackAccount, testAccount } from '../../app/(app)/admin/channels/actions.ts';
import { settled } from '../../lib/settled.ts';
import { SelectField } from '../shell/SelectField.tsx';
import {
  checkDetail,
  checkLabel,
  type AccountOutcome,
  type ChannelAccount,
  type TestCheck,
} from './account-model.ts';
import { useT } from '../shell/LocaleProvider.tsx';

export interface PanelProps {
  account: ChannelAccount;
  onDone: (outcome: AccountOutcome) => void;
}

function Checks({ checks }: { checks: TestCheck[] }) {
  const t = useT();
  if (checks.length === 0) return null;
  return (
    <ul data-testid="channel-checks" className="flex flex-col gap-1 text-sm">
      {checks.map((check) => {
        const detail = checkDetail(check, t);
        return (
          <li key={check.name} data-ok={check.ok} data-check={check.name}>
            <span className={check.ok ? 'text-success-600' : 'text-danger-600'}>
              {t(check.ok ? 'channels.admin.check.ok' : 'channels.admin.check.failed')}
            </span>{' '}
            <bdi>{checkLabel(check, t)}</bdi>
            {detail ? (
              <span className="text-muted">
                {' — '}
                <bdi>{detail}</bdi>
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** The optional test target: a chat id, address or (SMS) mobile number, and a bot channel; none
 * for a plugin. */
function TestTarget({ provider }: { provider: ChannelAccount['provider'] }) {
  const t = useT();
  if (provider === 'plugin')
    return <p className="text-sm text-muted">{t('channels.admin.test.pluginIntro')}</p>;
  const bot = !['email', 'kavenegar', 'sms_http'].includes(provider);
  const label = bot
    ? 'channels.admin.test.chat'
    : provider === 'email'
      ? 'channels.admin.test.address'
      : 'channels.admin.test.phone';
  return (
    <>
      <p className="text-sm text-muted">{t('channels.admin.test.intro')}</p>
      <Input name="test_recipient" dir="ltr" label={t(label)} />
      {bot ? (
        <Input name="test_channel" dir="ltr" label={t('channels.admin.test.channel')} />
      ) : null}
    </>
  );
}

export function TestPanel({ account, onDone }: PanelProps) {
  const t = useT();
  const [checks, setChecks] = useState<TestCheck[]>([]);
  const [pending, startTransition] = useTransition();
  return (
    <form
      aria-label={t('channels.admin.test.title', { name: account.display_name })}
      className="flex flex-col gap-3 rounded-control border border-line bg-surface p-6"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(async () => {
          const outcome = await settled(testAccount(account.id, data));
          setChecks(('checks' in outcome && outcome.checks) || []);
          onDone(outcome);
        });
      }}
    >
      <TestTarget provider={account.provider} />
      <div>
        <Button type="submit" disabled={pending}>
          {t('channels.admin.test.run')}
        </Button>
      </div>
      <Checks checks={checks} />
    </form>
  );
}

export function RollbackPanel({ account, onDone }: PanelProps) {
  const t = useT();
  const earlier = Array.from({ length: Math.max(account.version - 1, 0) }, (_, index) => index + 1);
  const [version, setVersion] = useState(String(earlier.at(-1) ?? ''));
  const [pending, startTransition] = useTransition();
  if (earlier.length === 0) return <p>{t('channels.admin.rollback.none')}</p>;
  return (
    <form
      aria-label={t('channels.admin.rollback.title', { name: account.display_name })}
      className="flex items-end gap-3 rounded-control border border-line bg-surface p-6"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () =>
          onDone(await settled(rollbackAccount(account.id, Number(version)))),
        );
      }}
    >
      <SelectField
        label={t('channels.admin.rollback.version')}
        value={version}
        options={earlier.reverse().map((value) => ({ value: String(value), label: String(value) }))}
        onChange={setVersion}
      />
      <Button type="submit" variant="secondary" disabled={pending}>
        {t('channels.admin.rollback.run')}
      </Button>
    </form>
  );
}
