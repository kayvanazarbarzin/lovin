'use client';
// The caller's notification channels (T-568): in-app, email and Bale (with the chat id of the
// user's chat with the tenant's bot). The API stores them; Bale needs a chat id.
import { Button, Input } from '@lavin/ui';
import { savePreferences } from '../../app/(app)/notifications/actions.ts';
import { LOST_PROBLEMS } from '../../lib/problems.ts';
import { useFormAction } from '../../lib/use-form-action.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { CHANNELS, type Preference, type PreferenceState } from './model.ts';

function ChannelChoices({ initial }: { initial: Preference[] }) {
  const t = useT();
  const enabled = (channel: string) =>
    initial.some((item) => item.channel === channel && item.enabled);
  return (
    <fieldset className="flex flex-wrap gap-4">
      <legend className="sr-only">{t('notifications.preferences.title')}</legend>
      {CHANNELS.map((channel) => (
        <label key={channel} className="flex items-center gap-2">
          <input type="checkbox" name={channel} defaultChecked={enabled(channel)} />
          {t(`notifications.channel.${channel}`)}
        </label>
      ))}
    </fieldset>
  );
}

function Outcome({ state }: { state: PreferenceState }) {
  const t = useT();
  if (state.status === 'saved')
    return (
      <p role="status" className="text-sm text-success-600">
        {t('notifications.preferences.saved')}
      </p>
    );
  if (state.status !== 'error') return null;
  const reason = state.reason === 'bale_chat_id' ? 'baleChatId' : 'failed';
  const lost = LOST_PROBLEMS[state.reason];
  return (
    <p role="alert" className="text-sm text-danger-600">
      {t(lost ?? `notifications.preferences.error.${reason}`)}
    </p>
  );
}

export function PreferencesForm({ initial }: { initial: Preference[] }) {
  const t = useT();
  const saving = useFormAction<PreferenceState>(savePreferences, { status: 'idle' }, (lost) => ({
    status: 'error',
    reason: lost.code,
  }));
  const { state, pending } = saving;
  const chatId = initial.find((item) => item.channel === 'bale')?.address ?? '';
  const chatError = state.status === 'error' && state.reason === 'bale_chat_id';
  return (
    <form
      {...saving.form}
      aria-labelledby="notification-channels"
      className="flex flex-col gap-3 rounded-control border border-line bg-surface p-4"
    >
      <h2 id="notification-channels">{t('notifications.preferences.title')}</h2>
      <p className="text-sm text-muted">{t('notifications.preferences.hint')}</p>
      <ChannelChoices initial={initial} />
      <Input
        name="bale_chat_id"
        inputMode="numeric"
        label={t('notifications.preferences.baleChatId')}
        hint={t('notifications.preferences.baleChatIdHint')}
        defaultValue={chatId}
        aria-invalid={chatError ? true : undefined}
      />
      <Outcome state={state} />
      <div>
        <Button type="submit" disabled={pending}>
          {t('notifications.preferences.save')}
        </Button>
      </div>
    </form>
  );
}
