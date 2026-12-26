'use client';
// New or edited territory (T-503, T-594): a name and one or more customer groups; and the delete
// button of a territory or quota row. The API decides; a refusal is shown in words next to the
// control.
import type { MessageKey } from '@lavin/i18n';
import { Button, ConfirmButton, Input } from '@lavin/ui';
import { useId, useState, type ReactNode } from 'react';
import {
  createTerritory,
  removeItem,
  updateTerritory,
} from '../../app/(app)/admin/settings/quotas/actions.ts';
import type { Outcome } from '../../lib/api-call.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { Notice, type Message } from '../crm/Notice.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { QUOTA_PROBLEMS, type GroupChoice, type Territory } from './quota-model.ts';

/** Runs one server action at a time and keeps its outcome line (`done` on success, if given). */
export function useAction() {
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  async function run<T>(action: () => Promise<Outcome<T>>, done?: MessageKey) {
    setBusy(true);
    const result = await settled(action());
    setBusy(false);
    if (!result.ok) setMessage({ key: problemKey(QUOTA_PROBLEMS, result), error: true });
    else setMessage(done ? { key: done, error: false } : null);
    return result.ok;
  }
  return { message, busy, run, clear: () => setMessage(null) };
}

export type Action = ReturnType<typeof useAction>;

export function FormFrame(props: {
  title: string;
  submit: string;
  busy: boolean;
  message: Message;
  onSubmit: (form: HTMLFormElement) => void;
  onCancel?: (() => void) | undefined;
  children: ReactNode;
}) {
  const t = useT();
  const heading = useId();
  return (
    <form
      aria-labelledby={heading}
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit(event.currentTarget);
      }}
      className="flex flex-col gap-3 rounded-control border border-line bg-surface p-4"
    >
      <h3 id={heading}>{props.title}</h3>
      {props.children}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={props.busy}>
          {props.submit}
        </Button>
        {props.onCancel ? (
          <Button type="button" variant="secondary" onClick={props.onCancel}>
            {t('common.cancel')}
          </Button>
        ) : null}
      </div>
      <Notice message={props.message} />
    </form>
  );
}

/** Uncontrolled inputs, read on submit, so a new key starts them afresh. */
function TerritoryFields(props: { groups: GroupChoice[]; editing: Territory | null }) {
  const t = useT();
  const chosen = new Set(props.editing?.groups.map((group) => group.id));
  return (
    <>
      <Input
        label={t('quota.territory.name')}
        name="name"
        defaultValue={props.editing?.name ?? ''}
        maxLength={120}
        required
      />
      <fieldset className="flex flex-col gap-1">
        <legend className="text-sm font-medium text-ink">{t('quota.territory.groups')}</legend>
        {props.groups.map((group) => (
          <label key={group.id} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              name="group"
              value={group.id}
              defaultChecked={chosen.has(group.id)}
            />
            {group.name}
          </label>
        ))}
      </fieldset>
    </>
  );
}

/** The create or edit call for the values in the form. */
function territorySave(form: HTMLFormElement, editing: Territory | null) {
  const data = new FormData(form);
  const input = {
    name: String(data.get('name') ?? ''),
    group_ids: data.getAll('group').map(String),
  };
  return editing
    ? () => updateTerritory({ id: editing.id, version: editing.version }, input)
    : () => createTerritory(input);
}

export function TerritoryForm(props: {
  groups: GroupChoice[];
  editing: Territory | null;
  action: Action;
  onDone: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const { editing, action } = props;
  const [saves, setSaves] = useState(0);
  async function submit(form: HTMLFormElement) {
    const done = editing ? 'quota.territory.saved' : 'quota.territory.created';
    if (!(await action.run(territorySave(form, editing), done))) return;
    setSaves((count) => count + 1);
    props.onDone();
  }
  return (
    <FormFrame
      title={
        editing ? t('quota.territory.editing', { name: editing.name }) : t('quota.territory.new')
      }
      submit={editing ? t('common.save') : t('quota.territory.create')}
      busy={action.busy}
      message={action.message}
      onSubmit={(form) => void submit(form)}
      onCancel={editing ? props.onCancel : undefined}
    >
      <TerritoryFields
        key={`${editing?.id ?? 'new'}-${saves}`}
        groups={props.groups}
        editing={editing}
      />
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
  const locale = useLocale();
  const { message, busy, run } = useAction();
  const target = { id: props.id, version: props.version };
  return (
    <div className="flex flex-col gap-1">
      <ConfirmButton
        locale={locale}
        size="sm"
        disabled={busy}
        question={t('quota.remove.question', { name: props.name })}
        consequence={t('quota.remove.consequence')}
        action={t('quota.remove', { name: props.name })}
        onConfirm={() => void run(() => removeItem(props.kind, target))}
      />
      <Notice message={message} />
    </div>
  );
}
