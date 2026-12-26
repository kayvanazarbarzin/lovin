'use client';
// Cover editor (T-519, CNT-012): a background from the library (an image, or a video and the
// second of the frame to use), a template of the same unit for colours and type, a title and a
// subtitle with their colours, the logo and the target sizes. Submitting queues one cover job; the
// palette and font checks come back at once and the finished covers land in the asset library.
import { Button, Input } from '@lavin/ui';
import { useState } from 'react';
import { createCover } from '../../app/(app)/content/covers/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { SelectField } from '../shell/SelectField.tsx';
import { useT } from '../shell/LocaleProvider.tsx';
import type { Asset } from './asset-model.ts';
import { CoverChecks } from './CoverChecks.tsx';
import {
  canSubmit,
  COVER_SIZES,
  coverBody,
  LAYER_MAX,
  templatesFor,
  type CoverInput,
  type CoverJob,
  type CoverLayer,
} from './cover-model.ts';
import type { Template } from './template-model.ts';

const PROBLEMS = {
  COVER_BACKGROUND_NOT_IMAGE: 'cover.problem.background',
  COVER_OTHER_UNIT: 'cover.problem.unit',
  VALIDATION_FAILED: 'cover.problem.validation',
} as const;

function LayerFields(props: { layer: CoverLayer; onChange: (next: CoverLayer) => void }) {
  const t = useT();
  const { layer } = props;
  return (
    <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
      <Input
        label={t(`cover.layer.${layer.role}`)}
        value={layer.text}
        maxLength={LAYER_MAX}
        onChange={(event) => props.onChange({ ...layer, text: event.target.value })}
      />
      <Input
        type="color"
        label={t(`cover.colour.${layer.role}`)}
        value={layer.color ?? '#ffffff'}
        onChange={(event) => props.onChange({ ...layer, color: event.target.value })}
      />
    </div>
  );
}

function OutputFields(props: { input: CoverInput; onChange: (next: CoverInput) => void }) {
  const t = useT();
  const toggle = (size: CoverInput['sizes'][number], on: boolean) =>
    props.onChange({
      ...props.input,
      sizes: on ? [...props.input.sizes, size] : props.input.sizes.filter((item) => item !== size),
    });
  return (
    <fieldset className="flex flex-wrap gap-4">
      <legend className="mb-1 text-sm font-medium">{t('cover.sizes')}</legend>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={props.input.logo}
          onChange={(event) => props.onChange({ ...props.input, logo: event.target.checked })}
        />
        {t('cover.logo')}
      </label>
      {COVER_SIZES.map((size) => (
        <label key={size} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={props.input.sizes.includes(size)}
            onChange={(event) => toggle(size, event.target.checked)}
          />
          {t(`cover.size.${size}`)}
        </label>
      ))}
    </fieldset>
  );
}

function initialInput(backgrounds: Asset[], templates: Template[]): CoverInput {
  const background = backgrounds[0];
  const template = templatesFor(templates, background)[0];
  const color = template?.layout.text_color ?? '#ffffff';
  return {
    template_id: template?.id ?? '',
    background_asset_id: background?.id ?? '',
    frame_at: 0,
    layers: [
      { role: 'title', text: '', color },
      { role: 'subtitle', text: '', color },
    ],
    logo: true,
    sizes: [...COVER_SIZES],
  };
}

function useCoverForm(backgrounds: Asset[], templates: Template[]) {
  const t = useT();
  const [input, setInput] = useState(() => initialInput(backgrounds, templates));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [job, setJob] = useState<CoverJob | null>(null);
  const background = backgrounds.find((item) => item.id === input.background_asset_id);
  const submit = async () => {
    setBusy(true);
    setNotice('');
    const outcome = await settled(createCover(coverBody(input, background)));
    setBusy(false);
    if (!outcome.ok) return setNotice(t(problemKey(PROBLEMS, outcome)));
    setJob(outcome.value);
  };
  const pickBackground = (id: string) => {
    const next = backgrounds.find((item) => item.id === id);
    const template = templatesFor(templates, next)[0];
    setInput({ ...input, background_asset_id: id, template_id: template?.id ?? '' });
  };
  const pickTemplate = (id: string) => {
    const color = templates.find((item) => item.id === id)?.layout.text_color ?? '#ffffff';
    setInput({ ...input, template_id: id, layers: input.layers.map((l) => ({ ...l, color })) });
  };
  return { input, setInput, background, busy, notice, job, submit, pickBackground, pickTemplate };
}

function PickFields(props: {
  form: ReturnType<typeof useCoverForm>;
  backgrounds: Asset[];
  templates: Template[];
}) {
  const t = useT();
  const { input, setInput, background, pickBackground, pickTemplate } = props.form;
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <SelectField
        label={t('cover.background')}
        value={input.background_asset_id}
        options={props.backgrounds.map((item) => ({
          value: item.id,
          label: `${item.title} (${t(`asset.kind.${item.kind}`)})`,
        }))}
        onChange={pickBackground}
      />
      <SelectField
        label={t('cover.template')}
        value={input.template_id}
        options={templatesFor(props.templates, background).map((item) => ({
          value: item.id,
          label: item.name,
        }))}
        onChange={pickTemplate}
      />
      {background?.kind === 'video' ? (
        <Input
          type="number"
          label={t('cover.frameAt')}
          min={0}
          step={0.1}
          value={input.frame_at ?? 0}
          onChange={(event) => setInput({ ...input, frame_at: Number(event.target.value) })}
        />
      ) : null}
    </div>
  );
}

export function CoverEditor(props: { backgrounds: Asset[]; templates: Template[] }) {
  const t = useT();
  const form = useCoverForm(props.backgrounds, props.templates);
  const { input, setInput } = form;
  if (props.backgrounds.length === 0) return <p>{t('cover.noBackground')}</p>;
  const setLayer = (index: number, layer: CoverLayer) =>
    setInput({ ...input, layers: input.layers.map((item, at) => (at === index ? layer : item)) });
  return (
    <div className="flex flex-col gap-4">
      <form
        aria-label={t('cover.form')}
        className="flex flex-col gap-4 rounded-control border border-line bg-surface p-4"
        onSubmit={(event) => {
          event.preventDefault();
          void form.submit();
        }}
      >
        <PickFields form={form} backgrounds={props.backgrounds} templates={props.templates} />
        {input.layers.map((layer, index) => (
          <LayerFields key={layer.role} layer={layer} onChange={(next) => setLayer(index, next)} />
        ))}
        <OutputFields input={input} onChange={setInput} />
        <Button type="submit" disabled={form.busy || !canSubmit(input)}>
          {t('cover.submit')}
        </Button>
        <p role="status" aria-live="polite">
          {form.notice}
        </p>
      </form>
      {form.job ? <CoverChecks job={form.job} /> : null}
    </div>
  );
}
