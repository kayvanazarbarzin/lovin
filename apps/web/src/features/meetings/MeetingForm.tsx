'use client';
// New meeting of a lead or deal (T-574): title, Jalali day, start and end time in Tehran, colleagues
// (when the caller may list them) and guests by name with an optional e-mail. Created → the meeting
// page; the API's refusal (length cap, unknown colleague, scope) comes back as a Persian message.
import { Button, Input, JalaliDatePicker } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { createMeeting } from '../../app/(app)/meetings/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useLocale, useT, useWeekStart } from '../shell/LocaleProvider.tsx';
import {
  GUESTS_MAX,
  MEETING_PROBLEMS,
  meetingBody,
  TITLE_MAX,
  type Guest,
  type MeetingForm as Form,
  type RelatedType,
} from './meeting-model.ts';

export interface MeetingFormProps {
  related: { type: RelatedType; id: string };
  people: { id: string; name: string }[];
}

type Set = <K extends keyof Form>(key: K, value: Form[K]) => void;

function When({ form, set }: { form: Form; set: Set }) {
  const t = useT();
  const locale = useLocale();
  const weekStart = useWeekStart();
  return (
    <div className="flex flex-wrap items-end gap-3">
      <JalaliDatePicker
        label={t('meeting.form.day')}
        value={form.day}
        onChange={(value) => set('day', value ?? '')}
        locale={locale}
        weekStart={weekStart}
      />
      {(['start', 'end'] as const).map((key) => (
        <Input
          key={key}
          label={t(key === 'start' ? 'meeting.form.start' : 'meeting.form.end')}
          type="time"
          dir="ltr"
          value={form[key]}
          onChange={(event) => set(key, event.target.value)}
        />
      ))}
    </div>
  );
}

function Colleagues(props: { people: MeetingFormProps['people']; form: Form; set: Set }) {
  const t = useT();
  if (props.people.length === 0) return null;
  const toggle = (id: string, on: boolean) =>
    props.set('users', on ? [...props.form.users, id] : props.form.users.filter((u) => u !== id));
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-sm font-medium">{t('meeting.form.colleagues')}</legend>
      {props.people.map((person) => (
        <label key={person.id} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={props.form.users.includes(person.id)}
            onChange={(event) => toggle(person.id, event.target.checked)}
          />
          <span dir="auto">{person.name}</span>
        </label>
      ))}
    </fieldset>
  );
}

function GuestRow(props: {
  guest: Guest;
  number: number;
  onChange: (patch: Partial<Guest>) => void;
  onRemove: () => void;
}) {
  const t = useT();
  const { guest, number } = props;
  return (
    <div className="flex flex-wrap items-end gap-3">
      <Input
        label={t('meeting.form.guestName', { number })}
        value={guest.name}
        maxLength={TITLE_MAX}
        onChange={(event) => props.onChange({ name: event.target.value })}
      />
      <Input
        label={t('meeting.form.guestEmail', { number })}
        type="email"
        dir="ltr"
        value={guest.email}
        onChange={(event) => props.onChange({ email: event.target.value })}
      />
      <Button variant="secondary" size="sm" onClick={props.onRemove}>
        {t('meeting.form.removeGuest', { number })}
      </Button>
    </div>
  );
}

function Guests({ form, set }: { form: Form; set: Set }) {
  const t = useT();
  const change = (index: number, patch: Partial<Guest>) =>
    set(
      'guests',
      form.guests.map((guest, at) => (at === index ? { ...guest, ...patch } : guest)),
    );
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">{t('meeting.form.guests')}</legend>
      {form.guests.map((guest, index) => (
        <GuestRow
          key={index}
          guest={guest}
          number={index + 1}
          onChange={(patch) => change(index, patch)}
          onRemove={() =>
            set(
              'guests',
              form.guests.filter((_, at) => at !== index),
            )
          }
        />
      ))}
      {form.guests.length < GUESTS_MAX ? (
        <div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => set('guests', [...form.guests, { name: '', email: '' }])}
          >
            {t('meeting.form.addGuest')}
          </Button>
        </div>
      ) : null}
    </fieldset>
  );
}

const EMPTY: Form = { title: '', day: '', start: '10:00', end: '11:00', users: [], guests: [] };

/** Creates the meeting and opens its page; a refusal becomes the notice. */
function useCreate(related: MeetingFormProps['related']) {
  const t = useT();
  const router = useRouter();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (form: Form) => {
    const body = meetingBody(form, related);
    if (!body.ok) return setNotice(t(problemKey(MEETING_PROBLEMS, body)));
    setBusy(true);
    const outcome = await settled(createMeeting(body.value));
    setBusy(false);
    if (!outcome.ok) return setNotice(t(problemKey(MEETING_PROBLEMS, outcome)));
    router.push(`/meetings/${outcome.value.id}`);
  };
  return { notice, busy, submit };
}

export function MeetingForm(props: MeetingFormProps) {
  const t = useT();
  const [form, setForm] = useState<Form>(EMPTY);
  const { notice, busy, submit } = useCreate(props.related);
  const set: Set = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  return (
    <fieldset className="flex flex-col gap-3 rounded-control border border-line bg-surface p-4">
      <legend className="px-1 text-sm font-medium">{t('meeting.form.title')}</legend>
      <Input
        label={t('meeting.form.name')}
        value={form.title}
        maxLength={TITLE_MAX}
        onChange={(event) => set('title', event.target.value)}
      />
      <When form={form} set={set} />
      <Colleagues people={props.people} form={form} set={set} />
      <Guests form={form} set={set} />
      <div className="flex items-center gap-3">
        <Button disabled={busy} onClick={() => void submit(form)}>
          {t('meeting.form.submit')}
        </Button>
        {notice ? (
          <span role="status" className="text-sm text-danger-600">
            {notice}
          </span>
        ) : null}
      </div>
    </fieldset>
  );
}
