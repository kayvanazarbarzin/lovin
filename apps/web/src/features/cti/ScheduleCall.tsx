'use client';
// Schedule a call (T-585) from the contact or case page, for a user with `cti.call.dial`: the number
// (the contact's phone when the page knows it), a Jalali day and a Tehran time. At that time the
// gateway rings the caller's own extension and dials the number. The key changes with the form, so
// a second click on the same form is the same request and the phone rings once.
import { formatDate } from '@lavin/i18n';
import { Button, Input, JalaliDatePicker } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { scheduleCall } from '../../app/(app)/cti/schedule-actions.ts';
import { answerOr } from '../../lib/settled.ts';
import { lostProblem } from '../../lib/problems.ts';
import { useLocale, useT, useWeekStart } from '../shell/LocaleProvider.tsx';
import { FormNotice, type Notice } from './FormNotice.tsx';
import {
  DEFAULT_TIME,
  scheduleBody,
  type Related,
  type ScheduleForm,
} from './schedule-call-model.ts';

interface Props {
  number: string | null;
  related: Related;
}

function useSchedule(props: Props) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const [form, setForm] = useState<ScheduleForm>({
    number: props.number ?? '',
    day: '',
    time: DEFAULT_TIME,
  });
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const change = (name: keyof ScheduleForm, value: string) => {
    setForm((current) => ({ ...current, [name]: value }));
    setKey(crypto.randomUUID());
  };
  async function submit() {
    const checked = scheduleBody(form, props.related);
    if (!checked.ok) return setNotice({ kind: 'alert', key: checked.problem });
    setBusy(true);
    const outcome = await answerOr(
      scheduleCall({ ...form, related: props.related, key }),
      lostProblem,
    );
    setBusy(false);
    if (!outcome.ok) return setNotice({ kind: 'alert', key: outcome.problem });
    const when = formatDate(new Date(outcome.at), { locale, withTime: true });
    setNotice({ kind: 'status', text: t('cti.schedule.done', { number: outcome.to, when }) });
    router.refresh(); // the list of booked calls under the form (T-591)
  }
  return { form, change, notice, busy, submit };
}

type Change = (name: keyof ScheduleForm, value: string) => void;

function WhenFields({ form, change }: { form: ScheduleForm; change: Change }) {
  const t = useT();
  const locale = useLocale();
  const weekStart = useWeekStart();
  return (
    <>
      <JalaliDatePicker
        label={t('cti.schedule.day')}
        value={form.day}
        onChange={(value) => change('day', value ?? '')}
        locale={locale}
        weekStart={weekStart}
      />
      <Input
        label={t('cti.schedule.time')}
        type="time"
        dir="ltr"
        required
        value={form.time}
        onChange={(event) => change('time', event.target.value)}
      />
    </>
  );
}

export function ScheduleCall(props: Props) {
  const t = useT();
  const { form, change, notice, busy, submit } = useSchedule(props);
  return (
    <form
      aria-label={t('cti.schedule.title')}
      className="flex max-w-xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h2>{t('cti.schedule.title')}</h2>
      <Input
        label={t('cti.schedule.number')}
        hint={t('cti.schedule.hint')}
        dir="ltr"
        inputMode="tel"
        maxLength={64}
        required
        value={form.number}
        onChange={(event) => change('number', event.target.value)}
      />
      <WhenFields form={form} change={change} />
      <div>
        <Button type="submit" disabled={busy}>
          {t('cti.schedule.submit')}
        </Button>
      </div>
      <FormNotice notice={notice} />
    </form>
  );
}
