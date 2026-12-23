'use client';
// One prompt version: its text (editable while a draft) and the steps its state offers — save,
// submit for approval, delete, activate (a second user) or roll back to it.
import type { MessageKey } from '@lavin/i18n';
import { Button, ConfirmButton } from '@lavin/ui';
import { useId, useState } from 'react';
import { changeStatus, deleteDraft, saveDraft } from '../../app/(app)/admin/ai/prompts/actions.ts';
import type { Outcome } from '../../lib/api-call.ts';
import { SelectField } from '../shell/SelectField.tsx';
import { TextAreaField } from '../shell/TextAreaField.tsx';
import {
  MODEL_REFS,
  stepsFor,
  type ModelRef,
  type PromptDetail,
  type PromptStep,
} from './prompt-model.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { useUnsavedWarning } from '../shell/useUnsaved.ts';

export interface PromptEditorProps {
  prompt: PromptDetail;
  canEdit: boolean;
  canPublish: boolean;
  busy: boolean;
  /** Runs a step; `gone`: the version no longer exists afterwards (deleted draft). */
  run: (action: () => Promise<Outcome<unknown>>, done: MessageKey, gone?: boolean) => void;
  onCopy: (prompt: PromptDetail) => void;
}

const LABELS: Record<PromptStep, MessageKey> = {
  save: 'ai.prompt.save',
  submit: 'ai.prompt.submit',
  delete: 'ai.prompt.delete',
  activate: 'ai.prompt.activate',
  rollback: 'ai.prompt.rollback',
};

function stepActions(props: PromptEditorProps, draft: { body: string; model_ref: ModelRef }) {
  const { id } = props.prompt;
  const actions: Record<PromptStep, () => void> = {
    save: () => props.run(() => saveDraft(id, draft), 'ai.prompt.saved'),
    submit: () => props.run(() => changeStatus(id, 'submit'), 'ai.prompt.submitted'),
    delete: () => props.run(() => deleteDraft(id), 'ai.prompt.deleted', true),
    activate: () => props.run(() => changeStatus(id, 'activate'), 'ai.prompt.activated'),
    rollback: () => props.run(() => changeStatus(id, 'rollback'), 'ai.prompt.rolledBack'),
  };
  return actions;
}

function Steps(props: PromptEditorProps & { draft: { body: string; model_ref: ModelRef } }) {
  const t = useT();
  const locale = useLocale();
  const actions = stepActions(props, props.draft);
  return (
    <div className="flex flex-wrap gap-2">
      {stepsFor(props.prompt, props).map((step) =>
        step === 'delete' ? (
          <ConfirmButton
            key={step}
            locale={locale}
            disabled={props.busy}
            question={t('ai.prompt.delete.question', { key: props.prompt.key })}
            consequence={t('ai.prompt.delete.consequence')}
            action={t(LABELS[step])}
            onConfirm={actions[step]}
          />
        ) : (
          <Button
            key={step}
            variant={step === 'save' ? 'secondary' : 'primary'}
            disabled={props.busy}
            onClick={actions[step]}
          >
            {t(LABELS[step])}
          </Button>
        ),
      )}
      {props.canEdit ? (
        <Button variant="ghost" onClick={() => props.onCopy(props.prompt)}>
          {t('ai.prompt.copy')}
        </Button>
      ) : null}
    </div>
  );
}

function ModelField(props: {
  editable: boolean;
  value: ModelRef;
  onChange: (value: ModelRef) => void;
}) {
  const t = useT();
  if (!props.editable)
    return (
      <p className="text-sm">
        {t('ai.prompt.model')}: {t(`ai.prompt.model.${props.value}`)}
      </p>
    );
  return (
    <SelectField
      label={t('ai.prompt.model')}
      value={props.value}
      options={MODEL_REFS.map((value) => ({ value, label: t(`ai.prompt.model.${value}`) }))}
      onChange={(value) => props.onChange(value as ModelRef)}
    />
  );
}

export function PromptEditor(props: PromptEditorProps) {
  const t = useT();
  const { prompt } = props;
  const [body, setBody] = useState(prompt.body);
  const [modelRef, setModelRef] = useState<ModelRef>(prompt.model_ref);
  const titleId = useId();
  const editable = prompt.status === 'draft' && props.canEdit;
  useUnsavedWarning(body !== prompt.body || modelRef !== prompt.model_ref);
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <h2 id={titleId}>
        <bdi dir="ltr">{prompt.key}</bdi> — {t('ai.prompt.version', { version: prompt.version })}
      </h2>
      <p data-testid="prompt-status" className="text-sm">
        {t('ai.prompt.statusLabel')}: {t(`ai.prompt.status.${prompt.status}`)}
      </p>
      <ModelField editable={editable} value={modelRef} onChange={setModelRef} />
      <TextAreaField
        label={t('ai.prompt.body')}
        rows={10}
        maxLength={50_000}
        readOnly={!editable}
        value={body}
        onChange={setBody}
      />
      <Steps {...props} draft={{ body, model_ref: modelRef }} />
    </section>
  );
}
