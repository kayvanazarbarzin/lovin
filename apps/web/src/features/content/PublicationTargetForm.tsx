'use client';
// New publication target of a draft's open review (T-572): a Bale, Telegram or Rubika account, the
// channel's chat id, optionally a finished image render of the reviewed version and optionally its
// own Jalali day and time in Tehran (without a day it goes out at the review's time).
import { formatDate } from '@lavin/i18n';
import { Button, Input, JalaliDatePicker } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { addPublication } from '../../app/(app)/content/drafts/publication-actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useLocale, useT, useWeekStart } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import {
  PUBLICATION_PROBLEMS,
  providerKey,
  targetBody,
  type PublishAccount,
  type TargetForm,
} from './publication-model.ts';
import type { Render } from './template-model.ts';

export interface PublicationTargetFormProps {
  draftId: string;
  accounts: PublishAccount[];
  renders: Render[];
  onNotice: (text: string) => void;
}

type Set = <K extends keyof TargetForm>(key: K, value: TargetForm[K]) => void;

export interface TimeFieldsProps {
  day: string;
  time: string;
  onDay: (day: string) => void;
  onTime: (time: string) => void;
}

/** A Jalali day and a clock time in Tehran (also used to change a target's own time). */
export function PublishTimeFields(props: TimeFieldsProps) {
  const t = useT();
  const locale = useLocale();
  const weekStart = useWeekStart();
  return (
    <>
      <JalaliDatePicker
        label={t('publication.form.day')}
        value={props.day}
        onChange={(value) => props.onDay(value ?? '')}
        locale={locale}
        weekStart={weekStart}
      />
      <Input
        label={t('publication.form.time')}
        type="time"
        dir="ltr"
        value={props.time}
        onChange={(event) => props.onTime(event.target.value)}
      />
    </>
  );
}

function useRenderOptions(renders: Render[]) {
  const t = useT();
  const locale = useLocale();
  const none = { value: '', label: t('publication.form.noImage') };
  return [
    none,
    ...renders.map((render) => ({
      value: render.id,
      label: `${t(`template.kinds.${render.kind}`)} · ${formatDate(new Date(render.created_at), { locale, withTime: true })}`,
    })),
  ];
}

function OwnTime({ form, set }: { form: TargetForm; set: Set }) {
  const t = useT();
  return (
    <>
      <div className="flex flex-wrap items-end gap-3">
        <PublishTimeFields
          day={form.day}
          time={form.time}
          onDay={(day) => set('day', day)}
          onTime={(time) => set('time', time)}
        />
      </div>
      <p className="text-sm text-muted">{t('publication.form.timeHint')}</p>
    </>
  );
}

function Fields(props: PublicationTargetFormProps & { form: TargetForm; set: Set }) {
  const t = useT();
  const { form, set } = props;
  const renderOptions = useRenderOptions(props.renders);
  return (
    <>
      <SelectField
        label={t('publication.form.account')}
        value={form.account_id}
        options={props.accounts.map((account) => ({
          value: account.id,
          label: `${account.display_name} (${t(providerKey(account.provider))})`,
        }))}
        onChange={(value) => set('account_id', value)}
      />
      <Input
        label={t('publication.form.chat')}
        hint={t('publication.form.chatHint')}
        dir="ltr"
        value={form.chat_id}
        maxLength={64}
        onChange={(event) => set('chat_id', event.target.value)}
      />
      <SelectField
        label={t('publication.form.image')}
        value={form.render_id}
        options={renderOptions}
        onChange={(value) => set('render_id', value)}
      />
      <OwnTime form={form} set={set} />
    </>
  );
}

export function PublicationTargetForm(props: PublicationTargetFormProps) {
  const t = useT();
  const router = useRouter();
  const empty = { account_id: props.accounts[0]?.id ?? '', chat_id: '', render_id: '' };
  const [form, setForm] = useState<TargetForm>({ ...empty, day: '', time: '10:00' });
  const [busy, setBusy] = useState(false);
  if (props.accounts.length === 0)
    return <p className="text-sm text-muted">{t('publication.form.noAccounts')}</p>;
  const set: Set = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const submit = async () => {
    const body = targetBody(form);
    if (!body.ok) return props.onNotice(t(problemKey(PUBLICATION_PROBLEMS, body)));
    setBusy(true);
    const outcome = await settled(addPublication(props.draftId, body.value));
    setBusy(false);
    if (!outcome.ok) return props.onNotice(t(problemKey(PUBLICATION_PROBLEMS, outcome)));
    props.onNotice(t('publication.added'));
    setForm((current) => ({ ...current, chat_id: '', day: '' }));
    router.refresh();
  };
  return (
    <fieldset className="flex flex-col gap-3 rounded-control border border-line bg-surface p-4">
      <legend className="px-1 text-sm font-medium">{t('publication.form.title')}</legend>
      <Fields {...props} form={form} set={set} />
      <div>
        <Button disabled={busy} onClick={() => void submit()}>
          {t('publication.form.submit')}
        </Button>
      </div>
    </fieldset>
  );
}
