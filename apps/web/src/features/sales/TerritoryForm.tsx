'use client';
// New territory (T-503): a name and one or more customer groups; and the delete button of a
// territory or quota row. The API decides; a refusal is shown in words next to the control.
import type { MessageKey } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { useId, useState, type ReactNode } from 'react';
import { createTerritory, removeItem } from '../../app/(app)/admin/settings/quotas/actions.ts';
import type { Outcome } from '../../lib/api-call.ts';
import { problemKey } from '../../lib/problems.ts';
import { Notice, type Message } from '../crm/Notice.tsx';
import { useT } from '../shell/LocaleProvider.tsx';
import { QUOTA_PROBLEMS } from './quota-model.ts';

/** Runs one server action at a time and keeps its outcome line (`done` on success, if given). */
export function useAction() {
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  async function run<T>(action: () => Promise<Outcome<T>>, done?: MessageKey) {
    setBusy(true);
    const result = await action();
    setBusy(false);
    if (!result.ok) setMessage({ key: problemKey(QUOTA_PROBLEMS, result), error: true });
    else setMessage(done ? { key: done, error: false } : null);
    return result.ok;
  }
  return { message, busy, run };
}

export function FormFrame(props: {
  title: string;
  submit: string;
  busy: boolean;
  message: Message;
  onSubmit: () => void;
  children: ReactNode;
}) {
  const heading = useId();
  return (
    <form
      aria-labelledby={heading}
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
      className="flex flex-col gap-3 rounded-control border border-line bg-surface p-4"
    >
      <h3 id={heading} className="font-semibold">
        {props.title}
      </h3>
      {props.children}
      <div>
        <Button type="submit" disabled={props.busy}>
          {props.submit}
        </Button>
      </div>
      <Notice message={props.message} />
    </form>
  );
}

function GroupChoices(props: {
  groups: { id: string; name: string }[];
  chosen: string[];
  onChange: (chosen: string[]) => void;
}) {
  const t = useT();
  const toggle = (id: string, on: boolean) =>
    props.onChange(on ? [...props.chosen, id] : props.chosen.filter((item) => item !== id));
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-sm font-medium text-ink">{t('quota.territory.groups')}</legend>
      {props.groups.map((group) => (
        <label key={group.id} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={props.chosen.includes(group.id)}
            onChange={(event) => toggle(group.id, event.target.checked)}
          />
          {group.name}
        </label>
      ))}
    </fieldset>
  );
}

export function TerritoryForm({ groups }: { groups: { id: string; name: string }[] }) {
  const t = useT();
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const { message, busy, run } = useAction();
  async function submit() {
    const action = () => createTerritory({ name, group_ids: chosen });
    if (!(await run(action, 'quota.territory.created'))) return;
    setName('');
    setChosen([]);
  }
  return (
    <FormFrame
      title={t('quota.territory.new')}
      submit={t('quota.territory.create')}
      busy={busy}
      message={message}
      onSubmit={() => void submit()}
    >
      <Input
        label={t('quota.territory.name')}
        value={name}
        maxLength={120}
        required
        onChange={(event) => setName(event.target.value)}
      />
      <GroupChoices groups={groups} chosen={chosen} onChange={setChosen} />
    </FormFrame>
  );
}

export function RemoveButton(props: {
  kind: 'territories' | 'quotas';
  id: string;
  version: number;
  name: string;
}) {
  const t = useT();
  const { message, busy, run } = useAction();
  const target = { id: props.id, version: props.version };
  return (
    <div className="flex flex-col gap-1">
      <Button
        variant="secondary"
        size="sm"
        disabled={busy}
        onClick={() => void run(() => removeItem(props.kind, target))}
      >
        {t('quota.remove', { name: props.name })}
      </Button>
      <Notice message={message} />
    </div>
  );
}
