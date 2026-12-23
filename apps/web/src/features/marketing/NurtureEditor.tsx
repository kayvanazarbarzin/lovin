'use client';
// The nurture editor (T-515): the step list with add and remove, checked on the page before it is
// sent (the rows that are not valid are named), then either a new program (with its unit, name
// and optional topic) or a new version of an existing one — enrolments already running keep the
// version they started on. Every save reloads the page from the server.
import { Button, Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  createNurtureProgram,
  publishNurtureVersion,
  type ProgramForm,
} from '../../app/(app)/marketing/nurture/actions.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import { useUnsavedValue } from '../shell/useUnsaved.ts';
import { FormShell, useAction } from './FormShell.tsx';
import {
  blankRow,
  rowOf,
  stepsOf,
  STEP_TYPES,
  type ApiStep,
  type StepRow,
} from './nurture-model.ts';
import { NurtureStepRow } from './NurtureStepRow.tsx';

type Account = { id: string; display_name: string; provider: string };

export interface NurtureEditorProps {
  accounts: Account[];
  /** Publishing a new version of this program; without it the editor creates a program. */
  programId?: string;
  steps?: ApiStep[];
  units?: { id: string; name: string }[];
}

function useRows(initial: ApiStep[]) {
  const [rows, setRows] = useState<StepRow[]>(initial.length ? initial.map(rowOf) : [blankRow()]);
  const markSaved = useUnsavedValue(rows);
  const set = (index: number) => (key: keyof StepRow, value: string) =>
    setRows((current) => current.map((row, at) => (at === index ? { ...row, [key]: value } : row)));
  const remove = (index: number) => () =>
    setRows((current) => current.filter((_, at) => at !== index));
  const add = (type: StepRow['type']) => setRows((current) => [...current, blankRow(type)]);
  return { rows, set, remove, add, markSaved, reset: () => setRows([blankRow()]) };
}

function ProgramFields(props: {
  form: ProgramForm;
  setForm: (form: ProgramForm) => void;
  units: { id: string; name: string }[];
}) {
  const t = useT();
  const { form, setForm } = props;
  return (
    <>
      <SelectField
        label={t('nurture.unit')}
        value={form.business_unit_id}
        options={props.units.map((unit) => ({ value: unit.id, label: unit.name }))}
        onChange={(value) => setForm({ ...form, business_unit_id: value })}
      />
      <Input
        label={t('nurture.name')}
        dir="auto"
        maxLength={200}
        value={form.name}
        onChange={(event) => setForm({ ...form, name: event.target.value })}
      />
      <Input
        label={t('nurture.topic')}
        dir="auto"
        maxLength={50}
        value={form.topic}
        onChange={(event) => setForm({ ...form, topic: event.target.value })}
      />
    </>
  );
}

function StepList(props: { editor: ReturnType<typeof useRows>; accounts: Account[] }) {
  const t = useT();
  const { editor } = props;
  const [addType, setAddType] = useState<StepRow['type']>('send');
  return (
    <div className="flex flex-col gap-3 md:col-span-2">
      {editor.rows.map((row, index) => (
        <NurtureStepRow
          key={index}
          index={index}
          row={row}
          accounts={props.accounts}
          set={editor.set(index)}
          remove={editor.remove(index)}
        />
      ))}
      <div className="flex flex-wrap items-end gap-2">
        <SelectField
          label={t('nurture.step.addType')}
          value={addType}
          options={STEP_TYPES.map((value) => ({ value, label: t(`nurture.type.${value}`) }))}
          onChange={(value) => setAddType(value as StepRow['type'])}
        />
        <Button type="button" variant="secondary" onClick={() => editor.add(addType)}>
          {t('nurture.step.add')}
        </Button>
      </div>
    </div>
  );
}

export function NurtureEditor(props: NurtureEditorProps) {
  const t = useT();
  const router = useRouter();
  const action = useAction();
  const editor = useRows(props.steps ?? []);
  const [form, setForm] = useState<ProgramForm>({
    business_unit_id: props.units?.[0]?.id ?? '',
    name: '',
    topic: '',
  });
  const save = () => {
    const checked = stepsOf(editor.rows);
    if (!checked.ok)
      return action.setNotice(t('nurture.invalidSteps', { steps: checked.invalid.join('، ') }));
    void action.run(
      () =>
        props.programId
          ? publishNurtureVersion(props.programId, editor.rows)
          : createNurtureProgram(form, editor.rows),
      () => {
        (props.programId ? editor.markSaved : editor.reset)();
        router.refresh();
      },
    );
  };
  return (
    <FormShell
      label={t(props.programId ? 'nurture.editor' : 'nurture.new')}
      submit={t(props.programId ? 'nurture.publish' : 'nurture.create')}
      busy={action.busy}
      notice={action.notice}
      onSubmit={save}
    >
      {props.programId ? null : (
        <ProgramFields form={form} setForm={setForm} units={props.units ?? []} />
      )}
      <StepList editor={editor} accounts={props.accounts} />
    </FormShell>
  );
}
