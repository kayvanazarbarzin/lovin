'use client';
// Template studio (T-317): the templates of the brands in scope, and for template managers the
// create form and an edit form per template. Every saved layout is a new template version.
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { createTemplate, updateTemplate } from '../../app/(app)/content/templates/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import type { Brand } from './brand-model.ts';
import type { Template } from './template-model.ts';
import { TemplateForm, type TemplateInput } from './TemplateForm.tsx';

const PROBLEMS = {
  VALIDATION_FAILED: 'template.problem.invalid',
  VERSION_CONFLICT: 'template.problem.stale',
} as const;

function useStudio() {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const run = async (call: () => ReturnType<typeof createTemplate>, done: string) => {
    setBusy(true);
    const outcome = await settled(call());
    setBusy(false);
    if (!outcome.ok) return setNotice(t(problemKey(PROBLEMS, outcome)));
    setNotice(done);
    setEditing(null);
    router.refresh();
  };
  const create = (input: TemplateInput) => run(() => createTemplate(input), t('template.created'));
  const update = (template: Template, input: TemplateInput) =>
    run(
      () => updateTemplate(template.id, template.version, input),
      t('template.saved', { name: input.name }),
    );
  return { busy, notice, editing, setEditing, create, update };
}

function TemplateRow(props: {
  template: Template;
  brand: string;
  canManage: boolean;
  studio: ReturnType<typeof useStudio>;
}) {
  const t = useT();
  const { template, studio } = props;
  const open = studio.editing === template.id;
  return (
    <li className="flex flex-col gap-2 border-b border-line py-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-medium" dir="auto">
          {template.name}
        </span>
        <span className="text-sm text-muted">
          {t(`template.kinds.${template.kind}`)} · {props.brand} ·{' '}
          {t('template.version', { version: template.current_version })}
        </span>
        {props.canManage ? (
          <Button
            variant="secondary"
            onClick={() => studio.setEditing(open ? null : template.id)}
            aria-expanded={open}
          >
            {t('template.edit')}
          </Button>
        ) : null}
      </div>
      {open ? (
        <TemplateForm
          template={template}
          brands={[]}
          busy={studio.busy}
          onSubmit={(input) => void studio.update(template, input)}
        />
      ) : null}
    </li>
  );
}

export function TemplatesView(props: {
  templates: Template[];
  brands: Brand[];
  canManage: boolean;
}) {
  const t = useT();
  const studio = useStudio();
  const brands = new Map(props.brands.map((brand) => [brand.id, brand.name]));
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-muted">{t('template.formatsHint')}</p>
      {props.canManage && props.brands.length > 0 ? (
        <TemplateForm
          brands={props.brands}
          busy={studio.busy}
          onSubmit={(input) => void studio.create(input)}
        />
      ) : null}
      <p role="status" aria-live="polite">
        {studio.notice}
      </p>
      {props.templates.length === 0 ? (
        <p className="text-muted">{t('template.empty')}</p>
      ) : (
        <ul aria-label={t('template.list')}>
          {props.templates.map((template) => (
            <TemplateRow
              key={template.id}
              template={template}
              brand={brands.get(template.brand_id) ?? ''}
              canManage={props.canManage}
              studio={studio}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
