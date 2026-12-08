'use client';
// New prompt draft: a key (new or existing) with its text; "copy" on a version fills it in.
import { Button, Input } from '@lavin/ui';
import { useState } from 'react';
import { SelectField } from '../shell/SelectField.tsx';
import { TextAreaField } from '../shell/TextAreaField.tsx';
import { MODEL_REFS, PROMPT_KEY, type ModelRef } from './prompt-model.ts';
import { useT } from '../shell/LocaleProvider.tsx';

export interface DraftInput {
  key: string;
  body: string;
  model_ref: ModelRef;
}

export interface NewDraftFormProps {
  initial: DraftInput;
  busy: boolean;
  onCreate: (draft: DraftInput) => void;
}

function KeyField(props: { value: string; onChange: (key: string) => void }) {
  const t = useT();
  const valid = PROMPT_KEY.test(props.value);
  return (
    <Input
      label={t('ai.prompt.key')}
      hint={t('ai.prompt.key.hint')}
      dir="ltr"
      value={props.value}
      maxLength={80}
      {...(props.value && !valid ? { error: t('ai.prompt.key.invalid') } : {})}
      onChange={(event) => props.onChange(event.target.value.trim())}
    />
  );
}

export function NewDraftForm(props: NewDraftFormProps) {
  const t = useT();
  const [draft, setDraft] = useState(props.initial);
  const keyValid = PROMPT_KEY.test(draft.key);
  const change = (patch: Partial<DraftInput>) => setDraft((current) => ({ ...current, ...patch }));
  return (
    <form
      aria-label={t('ai.prompt.new')}
      className="flex flex-col gap-3 rounded-control border border-line bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (keyValid && draft.body.trim()) props.onCreate(draft);
      }}
    >
      <h2 className="font-semibold">{t('ai.prompt.new')}</h2>
      <KeyField value={draft.key} onChange={(key) => change({ key })} />
      <SelectField
        label={t('ai.prompt.model')}
        value={draft.model_ref}
        options={MODEL_REFS.map((value) => ({ value, label: t(`ai.prompt.model.${value}`) }))}
        onChange={(value) => change({ model_ref: value as ModelRef })}
      />
      <TextAreaField
        label={t('ai.prompt.body')}
        rows={6}
        maxLength={50_000}
        value={draft.body}
        onChange={(body) => change({ body })}
      />
      <div>
        <Button type="submit" disabled={props.busy || !keyValid || !draft.body.trim()}>
          {t('ai.prompt.create')}
        </Button>
      </div>
    </form>
  );
}
