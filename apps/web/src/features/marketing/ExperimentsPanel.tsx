'use client';
// A/B experiments of a campaign (T-511, behind `feature.marketing.experiments`): the list with
// live counts and results, and for editors a form for a new two-variant experiment on one of the
// campaign's touchpoints (its text, metric clicks) or lead forms (headline or submit button,
// metric submissions). Every change reloads the page from the server.
import { Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { createExperiment } from '../../app/(app)/marketing/experiment-actions.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import type { LeadForm, Touchpoint } from './campaign-model.ts';
import { ExperimentCard } from './ExperimentCard.tsx';
import {
  blankExperiment,
  type Experiment,
  type ExperimentForm,
  type Target,
} from './experiment-model.ts';
import { FormShell, useAction } from './FormShell.tsx';
import { channelKey } from './TouchpointItem.tsx';

export interface ExperimentsPanelProps {
  campaignId: string;
  experiments: Experiment[];
  touchpoints: Touchpoint[];
  forms: LeadForm[];
  canEdit: boolean;
}

type Field = keyof ExperimentForm;
const TEXTS: [Field, number][] = [
  ['name', 200],
  ['baseline', 2000],
  ['challenger', 2000],
];
const NUMBERS: Field[] = ['weight', 'min_sample', 'max_days'];

function subjectsOf(
  props: ExperimentsPanelProps,
  form: ExperimentForm,
  label: (id: string) => string,
) {
  if (form.target === 'touchpoint_text')
    return props.touchpoints.map((item) => ({ value: item.id, label: label(item.channel) }));
  return props.forms.map((item) => ({ value: item.id, label: item.title }));
}

interface FieldsProps {
  form: ExperimentForm;
  setForm: (update: (form: ExperimentForm) => ExperimentForm) => void;
  subjects: { value: string; label: string }[];
}

function ExperimentInputs(props: {
  form: ExperimentForm;
  set: (key: Field, value: string) => void;
}) {
  const t = useT();
  const { form, set } = props;
  return (
    <>
      {TEXTS.map(([key, max]) => (
        <Input
          key={key}
          label={t(`experiment.field.${key}`)}
          maxLength={max}
          dir="auto"
          value={form[key]}
          onChange={(event) => set(key, event.target.value)}
        />
      ))}
      {NUMBERS.map((key) => (
        <Input
          key={key}
          label={t(`experiment.field.${key}`)}
          inputMode="numeric"
          dir="ltr"
          value={form[key]}
          onChange={(event) => set(key, event.target.value)}
        />
      ))}
    </>
  );
}

function ExperimentFields({ form, setForm, subjects }: FieldsProps) {
  const t = useT();
  const set = (key: Field, value: string) => setForm((current) => ({ ...current, [key]: value }));
  const targets = (['touchpoint_text', 'landing_headline', 'form_cta'] as const).map((value) => ({
    value,
    label: t(`experiment.target.${value}`),
  }));
  return (
    <>
      <SelectField
        label={t('experiment.field.target')}
        value={form.target}
        options={targets}
        onChange={(value) =>
          setForm((current) => ({ ...current, target: value as Target, subject: '' }))
        }
      />
      <SelectField
        label={t('experiment.field.subject')}
        value={form.subject}
        options={[{ value: '', label: t('experiment.field.choose') }, ...subjects]}
        onChange={(value) => set('subject', value)}
      />
      <ExperimentInputs form={form} set={set} />
      <SelectField
        label={t('experiment.field.significance')}
        value={form.significance}
        options={['0.01', '0.05', '0.1'].map((value) => ({ value, label: value }))}
        dir="ltr"
        onChange={(value) => set('significance', value)}
      />
    </>
  );
}

function NewExperiment(props: ExperimentsPanelProps & { onDone: () => void }) {
  const t = useT();
  const action = useAction();
  const [form, setForm] = useState(blankExperiment());
  const subjects = subjectsOf(props, form, (channel) => t(channelKey(channel)));
  const save = () =>
    void action.run(
      () => createExperiment(props.campaignId, form),
      () => {
        setForm(blankExperiment());
        props.onDone();
      },
    );
  return (
    <FormShell
      label={t('experiment.new')}
      submit={t('experiment.create')}
      busy={action.busy}
      notice={action.notice}
      onSubmit={save}
    >
      <ExperimentFields form={form} setForm={setForm} subjects={subjects} />
    </FormShell>
  );
}

export function ExperimentsPanel(props: ExperimentsPanelProps) {
  const t = useT();
  const router = useRouter();
  const reload = () => router.refresh();
  return (
    <section className="flex flex-col gap-3" aria-labelledby="campaign-experiments">
      <h2 id="campaign-experiments" className="text-lg font-semibold">
        {t('experiment.title')}
      </h2>
      {props.experiments.length ? (
        <ul className="flex flex-col gap-3">
          {props.experiments.map((experiment) => (
            <ExperimentCard
              key={experiment.id}
              experiment={experiment}
              canEdit={props.canEdit}
              onDone={reload}
            />
          ))}
        </ul>
      ) : (
        <p className="text-sm">{t('experiment.empty')}</p>
      )}
      {props.canEdit ? <NewExperiment {...props} onDone={reload} /> : null}
    </section>
  );
}
