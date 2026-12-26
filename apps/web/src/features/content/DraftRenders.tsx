'use client';
// Renders of a draft (T-317): queue the current version with one of the brand's templates (the
// worker draws it; the request only queues), then each render's status, its refusal and its files.
// While a render waits or runs the page refreshes itself every few seconds.
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { renderFileUrl, requestRender } from '../../app/(app)/content/drafts/render-actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { SelectField } from '../shell/SelectField.tsx';
import { useT } from '../shell/LocaleProvider.tsx';
import { isPending, type Render, type RenderFile, type Template } from './template-model.ts';

const REFRESH_MS = 3_000;
const PROBLEMS = {
  UNKNOWN_TEMPLATE: 'render.problem.UNKNOWN_TEMPLATE',
  NOTHING_TO_RENDER: 'render.problem.NOTHING_TO_RENDER',
  TEXT_TOO_LONG: 'render.problem.TEXT_TOO_LONG',
  TOO_MANY_SLIDES: 'render.problem.TOO_MANY_SLIDES',
  STORAGE_NOT_CONFIGURED: 'render.problem.STORAGE_NOT_CONFIGURED',
} as const;

function FileLink(props: { render: Render; file: RenderFile; onProblem: (text: string) => void }) {
  const t = useT();
  const { file } = props;
  const label =
    file.width && file.height
      ? t('render.image', { number: file.number, width: file.width, height: file.height })
      : t('render.page', { number: file.number });
  const open = async () => {
    const outcome = await settled(renderFileUrl(props.render.id, file.number));
    if (!outcome.ok) return props.onProblem(t(problemKey(PROBLEMS, outcome)));
    window.open(outcome.value.url, '_blank', 'noopener');
  };
  return (
    <Button variant="secondary" onClick={() => void open()}>
      {label}
    </Button>
  );
}

function RenderRow(props: { render: Render; template: string; onProblem: (text: string) => void }) {
  const t = useT();
  const { render } = props;
  return (
    <li className="flex flex-col gap-2 border-b border-line py-3">
      <span className="text-sm">
        {t(`template.kinds.${render.kind}`)} · <bdi>{props.template}</bdi> ·{' '}
        {t('draft.versionNumber', { version: render.version_number })} ·{' '}
        <strong>{t(`render.status.${render.status}`)}</strong>
      </span>
      {render.error ? (
        <span className="text-sm text-danger-600">{t(`render.error.${render.error}`)}</span>
      ) : null}
      {render.files.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {render.files.map((file) => (
            <FileLink key={file.number} render={render} file={file} onProblem={props.onProblem} />
          ))}
        </div>
      ) : null}
    </li>
  );
}

interface DraftRendersProps {
  draftId: string;
  templates: Template[];
  renders: Render[];
  canRender: boolean;
}

/** Refreshes the server data while a render waits or runs. */
function useRefreshWhilePending(renders: Render[]) {
  const router = useRouter();
  const pending = renders.some(isPending);
  useEffect(() => {
    if (!pending) return undefined;
    const timer = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [pending, router]);
}

function RenderRequest(props: DraftRendersProps & { onNotice: (text: string) => void }) {
  const t = useT();
  const router = useRouter();
  const [templateId, setTemplateId] = useState(props.templates[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  if (!props.canRender) return null;
  if (props.templates.length === 0)
    return <p className="text-sm text-muted">{t('render.noTemplates')}</p>;
  const queue = async () => {
    setBusy(true);
    const outcome = await settled(requestRender(props.draftId, templateId));
    setBusy(false);
    props.onNotice(outcome.ok ? t('render.queued') : t(problemKey(PROBLEMS, outcome)));
    if (outcome.ok) router.refresh();
  };
  return (
    <div className="flex flex-wrap items-end gap-3">
      <SelectField
        label={t('render.template')}
        value={templateId}
        options={props.templates.map((template) => ({
          value: template.id,
          label: `${template.name} (${t(`template.kinds.${template.kind}`)})`,
        }))}
        onChange={setTemplateId}
      />
      <Button disabled={busy || !templateId} onClick={() => void queue()}>
        {t('render.request')}
      </Button>
    </div>
  );
}

export function DraftRenders(props: DraftRendersProps) {
  const t = useT();
  const [notice, setNotice] = useState('');
  useRefreshWhilePending(props.renders);
  const names = new Map(props.templates.map((template) => [template.id, template.name]));
  return (
    <section aria-labelledby="draft-renders" className="flex flex-col gap-3">
      <h2 id="draft-renders">{t('render.title')}</h2>
      <RenderRequest {...props} onNotice={setNotice} />
      <p role="status" aria-live="polite">
        {notice}
      </p>
      {props.renders.length === 0 ? (
        <p className="text-sm text-muted">{t('render.empty')}</p>
      ) : (
        <ul aria-label={t('render.title')}>
          {props.renders.map((render) => (
            <RenderRow
              key={render.id}
              render={render}
              template={names.get(render.template_id) ?? ''}
              onProblem={setNotice}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
