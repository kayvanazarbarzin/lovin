'use client';

import { useState, useTransition } from 'react';
import type { SampleVariables } from '@lavin/bpmn';
import { type MessageKey } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import {
  saveWorkflowDraft,
  submitWorkflowDraft,
} from '../../app/(app)/admin/bpm/designer/actions.ts';
import { settled } from '../../lib/settled.ts';
import { problemKey } from '../../lib/problems.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { useUnsavedValue } from '../shell/useUnsaved.ts';

/** What is saved: a BPMN process from the designer or a DMN table from the table editor. */
export interface WorkflowSource {
  key: string;
  kind: 'bpmn' | 'dmn';
  xml: () => Promise<string>;
  /** What the editor holds: unsaved once it differs from the last saved draft. */
  design: unknown;
  /** Initial sample variables for the simulate step, as JSON. */
  samples: string;
}

interface Props {
  source: WorkflowSource;
  setKey: (key: string) => void;
  canSubmit: boolean;
  hasProblems: boolean;
}

const resultMessage = {
  requested: 'bpm.designer.requested',
  validation_failed: 'bpm.designer.validationFailed',
  simulation_failed: 'bpm.designer.simulationFailed',
  request_failed: 'bpm.designer.submitFailed',
} satisfies Record<Awaited<ReturnType<typeof submitWorkflowDraft>>, MessageKey>;

function readVariables(source: string): SampleVariables | null {
  try {
    const value: unknown = JSON.parse(source);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const entries = Object.entries(value);
    if (entries.some(([, sample]) => !['number', 'boolean', 'string'].includes(typeof sample)))
      return null;
    return value as SampleVariables;
  } catch {
    return null;
  }
}

function useSubmission(source: WorkflowSource) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<MessageKey>();
  const [variables, setVariables] = useState(source.samples);
  const [saved, setSaved] = useState<{ xml: string; id: string }>();
  const markSaved = useUnsavedValue([source.key, source.design]);
  const run = (submit: boolean) =>
    startTransition(async () => {
      const samples = submit ? readVariables(variables) : null;
      if (submit && !samples) return setMessage('bpm.designer.invalidSamples');
      try {
        const xml = await source.xml();
        const draft = { key: source.key, xml, kind: source.kind };
        const id = saved?.xml === xml ? saved.id : await settled(saveWorkflowDraft(draft));
        if (!id) return setMessage('bpm.designer.saveFailed');
        if (typeof id === 'object') return setMessage(problemKey({}, id));
        setSaved({ id, xml });
        markSaved();
        if (!samples) return setMessage('bpm.designer.saved');
        const result = await settled(submitWorkflowDraft({ id, variables: samples }));
        setMessage(typeof result === 'object' ? problemKey({}, result) : resultMessage[result]);
      } catch {
        setMessage(submit ? 'bpm.designer.submitFailed' : 'bpm.designer.saveFailed');
      }
    });
  return { pending, message, run, variables, setVariables };
}

export function WorkflowActions({ source, setKey, canSubmit, hasProblems }: Props) {
  const t = useT();
  const state = useSubmission(source);
  const disabled = state.pending || !/^[A-Z]+-[A-Z0-9-]+$/.test(source.key);
  return (
    <div className="flex flex-wrap items-end gap-2 border-b border-line bg-surface p-2">
      <Input
        label={t('bpm.designer.key')}
        value={source.key}
        dir="ltr"
        maxLength={120}
        onChange={(event) => setKey(event.target.value)}
      />
      <Button
        size="sm"
        variant={canSubmit ? 'secondary' : 'primary'}
        disabled={disabled}
        onClick={() => state.run(false)}
      >
        {t('bpm.designer.saveDraft')}
      </Button>
      {canSubmit ? (
        <>
          <Input
            label={t('bpm.designer.sampleVariables')}
            value={state.variables}
            dir="ltr"
            maxLength={18_000}
            onChange={(event) => state.setVariables(event.target.value)}
          />
          <Button size="sm" disabled={disabled || hasProblems} onClick={() => state.run(true)}>
            {t('bpm.designer.submit')}
          </Button>
        </>
      ) : null}
      <span role="status">{state.message ? t(state.message) : null}</span>
    </div>
  );
}
