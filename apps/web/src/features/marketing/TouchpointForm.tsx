'use client';
// New touchpoint of a campaign (T-326): channel, its account and post target, content, segment
// (with preview), Jalali day and time in Tehran, and UTM parts (the API normalizes them).
import { Input, JalaliDatePicker } from '@lavin/ui';
import { useState } from 'react';
import { addTouchpoint } from '../../app/(app)/marketing/actions.ts';
import { useLocale, useT, useWeekStart } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import type { CampaignPageData } from './campaign-data.ts';
import { CHANNELS, UTM_PARTS, type TouchpointForm as Form } from './campaign-model.ts';
import { FormShell, useAction } from './FormShell.tsx';
import { SegmentPicker } from './SegmentPicker.tsx';
import { channelKey } from './TouchpointItem.tsx';

type Names = Pick<CampaignPageData, 'accounts' | 'drafts' | 'segments'>;

export interface TouchpointFormProps {
  campaignId: string;
  data: Names;
  onDone: () => void;
}

interface Fields {
  form: Form;
  set: (key: keyof Form, value: string) => void;
}

const blank = (): Form => ({
  channel: 'bale',
  channel_account_id: '',
  content_draft_id: '',
  segment_version_id: '',
  chat_id: '',
  day: '',
  time: '10:00',
  utm_source: '',
  utm_medium: '',
  utm_campaign: '',
  utm_term: '',
  utm_content: '',
});

/** Channel, account of that channel, post target and content. */
function Target({ form, set, data }: Fields & { data: Names }) {
  const t = useT();
  const none = { value: '', label: t('marketing.none') };
  const accounts = data.accounts.filter((account) => account.provider === form.channel);
  return (
    <>
      <SelectField
        label={t('marketing.touchpoint.channel')}
        value={form.channel}
        options={CHANNELS.map((channel) => ({ value: channel, label: t(channelKey(channel)) }))}
        onChange={(value) => {
          set('channel', value);
          set('channel_account_id', '');
          set('segment_version_id', '');
        }}
      />
      <SelectField
        label={t('marketing.touchpoint.account')}
        value={form.channel_account_id}
        options={[none, ...accounts.map((item) => ({ value: item.id, label: item.display_name }))]}
        onChange={(value) => set('channel_account_id', value)}
      />
      <Input
        label={t('marketing.touchpoint.chat')}
        hint={t('marketing.touchpoint.chatHint')}
        dir="ltr"
        maxLength={64}
        value={form.chat_id}
        onChange={(event) => set('chat_id', event.target.value)}
      />
      <SelectField
        label={t('marketing.touchpoint.content')}
        value={form.content_draft_id}
        options={[none, ...data.drafts.map((item) => ({ value: item.id, label: item.title }))]}
        onChange={(value) => set('content_draft_id', value)}
      />
    </>
  );
}

function When({ form, set }: Fields) {
  const t = useT();
  const locale = useLocale();
  const weekStart = useWeekStart();
  return (
    <>
      <JalaliDatePicker
        label={t('marketing.touchpoint.day')}
        value={form.day}
        onChange={(value) => set('day', value ?? '')}
        locale={locale}
        weekStart={weekStart}
      />
      <Input
        label={t('marketing.touchpoint.time')}
        type="time"
        dir="ltr"
        value={form.time}
        onChange={(event) => set('time', event.target.value)}
      />
    </>
  );
}

function Utm({ form, set }: Fields) {
  const t = useT();
  return (
    <fieldset className="grid gap-3 md:col-span-2 md:grid-cols-3">
      <legend className="text-sm font-medium">{t('marketing.touchpoint.utm')}</legend>
      {UTM_PARTS.map((part) => (
        <Input
          key={part}
          label={`utm_${part}`}
          dir="ltr"
          maxLength={200}
          value={form[`utm_${part}`]}
          onChange={(event) => set(`utm_${part}`, event.target.value)}
        />
      ))}
    </fieldset>
  );
}

export function TouchpointForm(props: TouchpointFormProps) {
  const t = useT();
  const [form, setForm] = useState(blank);
  const action = useAction();
  const set = (key: keyof Form, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));
  const save = () =>
    action.run(
      () => addTouchpoint(props.campaignId, form),
      () => {
        setForm(blank());
        action.setNotice(t('marketing.touchpoint.saved'));
        props.onDone();
      },
    );
  return (
    <FormShell
      label={t('marketing.touchpoint.new')}
      submit={t('marketing.touchpoint.create')}
      busy={action.busy}
      notice={action.notice}
      onSubmit={() => void save()}
    >
      <Target form={form} set={set} data={props.data} />
      <SegmentPicker
        segments={props.data.segments}
        channel={form.channel}
        value={form.segment_version_id}
        onChange={(value) => set('segment_version_id', value)}
      />
      <When form={form} set={set} />
      <Utm form={form} set={set} />
    </FormShell>
  );
}
