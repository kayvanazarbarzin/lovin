'use client';
// One template form (T-317): brand and kind when creating, then name and layout (colours, base
// font size, alignment). Saving a changed layout makes a new template version on the server.
import { Button, Input } from '@lavin/ui';
import { useState } from 'react';
import { SelectField } from '../shell/SelectField.tsx';
import { useT } from '../shell/LocaleProvider.tsx';
import type { Brand } from './brand-model.ts';
import {
  defaultLayout,
  FONT_SIZE,
  isLayout,
  TEMPLATE_KINDS,
  TEMPLATE_NAME_MAX,
  type Template,
  type TemplateKind,
  type TemplateLayout,
} from './template-model.ts';

const FORM = 'flex flex-col gap-3 rounded-control border border-line bg-surface p-4';
const COLORS = [
  ['background', 'template.background'],
  ['text_color', 'template.textColor'],
  ['accent', 'template.accent'],
] as const;

export interface TemplateInput {
  brand_id: string;
  kind: TemplateKind;
  name: string;
  layout: TemplateLayout;
}

function LayoutFields(props: { layout: TemplateLayout; onChange: (next: TemplateLayout) => void }) {
  const t = useT();
  const { layout } = props;
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {COLORS.map(([field, label]) => (
        <Input
          key={field}
          type="color"
          label={t(label)}
          value={layout[field]}
          onChange={(event) => props.onChange({ ...layout, [field]: event.target.value })}
        />
      ))}
      <Input
        type="number"
        label={t('template.fontSize')}
        min={FONT_SIZE.min}
        max={FONT_SIZE.max}
        value={layout.font_size}
        onChange={(event) => props.onChange({ ...layout, font_size: Number(event.target.value) })}
      />
      <SelectField
        label={t('template.align')}
        value={layout.align}
        options={(['start', 'center'] as const).map((value) => ({
          value,
          label: t(`template.aligns.${value}`),
        }))}
        onChange={(value) => props.onChange({ ...layout, align: value as TemplateLayout['align'] })}
      />
    </div>
  );
}

function CreateFields(props: {
  brands: Brand[];
  input: TemplateInput;
  onChange: (next: TemplateInput) => void;
}) {
  const t = useT();
  const { input } = props;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <SelectField
        label={t('template.brand')}
        value={input.brand_id}
        options={props.brands.map((brand) => ({ value: brand.id, label: brand.name }))}
        onChange={(brand_id) => props.onChange({ ...input, brand_id })}
      />
      <SelectField
        label={t('template.kind')}
        value={input.kind}
        options={TEMPLATE_KINDS.map((kind) => ({
          value: kind,
          label: t(`template.kinds.${kind}`),
        }))}
        onChange={(value) => {
          const kind = value as TemplateKind;
          props.onChange({ ...input, kind, layout: defaultLayout(kind) });
        }}
      />
    </div>
  );
}

interface TemplateFormProps {
  template?: Template;
  brands: Brand[];
  busy: boolean;
  onSubmit: (input: TemplateInput) => void;
}

function initialInput(props: TemplateFormProps): TemplateInput {
  const kind = props.template?.kind ?? 'story';
  return {
    brand_id: props.template?.brand_id ?? props.brands[0]?.id ?? '',
    kind,
    name: props.template?.name ?? '',
    layout: props.template?.layout ?? defaultLayout(kind),
  };
}

/** Create form when `template` is absent (needs `brands`), edit form otherwise. */
export function TemplateForm(props: TemplateFormProps) {
  const t = useT();
  const [input, setInput] = useState(() => initialInput(props));
  const ready = Boolean(input.brand_id) && input.name.trim() !== '' && isLayout(input.layout);
  const title = props.template ? 'template.editTitle' : 'template.createTitle';
  return (
    <form
      aria-label={t(title)}
      className={FORM}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) props.onSubmit(input);
      }}
    >
      <h2 className="font-semibold">{t(title)}</h2>
      {props.template ? null : (
        <CreateFields brands={props.brands} input={input} onChange={setInput} />
      )}
      <Input
        label={t('template.name')}
        maxLength={TEMPLATE_NAME_MAX}
        value={input.name}
        onChange={(event) => setInput({ ...input, name: event.target.value })}
      />
      <LayoutFields layout={input.layout} onChange={(layout) => setInput({ ...input, layout })} />
      <div>
        <Button type="submit" disabled={props.busy || !ready}>
          {t(props.template ? 'template.save' : 'template.create')}
        </Button>
      </div>
    </form>
  );
}
