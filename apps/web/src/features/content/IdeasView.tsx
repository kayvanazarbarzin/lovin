'use client';
// Idea inbox (T-313): new-idea form for holders of `content.draft.create`, a status filter (plain GET
// form, shareable URL) and the list with "idea → task" and archive; ticked ideas become drafts for a
// campaign (batch production, T-323). The API decides each step.
import { formatDate } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { archiveIdea, ideaToTask } from '../../app/(app)/content/ideas/actions.ts';
import type { Outcome } from '../../lib/api-call.ts';
import { SelectField } from '../shell/SelectField.tsx';
import { assetProblemText } from './asset-problems.ts';
import type { Asset } from './asset-model.ts';
import type { Brand } from './brand-model.ts';
import { IdeaBatch, type Campaign } from './IdeaBatch.tsx';
import { IdeaForm } from './IdeaForm.tsx';
import { IDEA_STATUSES, scorePercent, type Brief, type Idea } from './idea-model.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

export interface IdeasViewProps {
  ideas: Idea[];
  status: string;
  brands: Brand[];
  briefs: Brief[];
  assets: Asset[];
  boardHref: string | null;
  campaigns: Campaign[];
  can: { create: boolean; edit: boolean; task: boolean };
}

function StatusFilter({ status }: { status: string }) {
  const t = useT();
  const [value, setValue] = useState(status);
  return (
    <form method="get" aria-label={t('idea.filter')} className="flex items-end gap-3">
      <SelectField
        label={t('idea.status')}
        value={value}
        options={[
          { value: '', label: t('idea.status.all') },
          ...IDEA_STATUSES.map((item) => ({ value: item, label: t(`idea.status.${item}`) })),
        ]}
        onChange={setValue}
      />
      <input type="hidden" name="status" value={value} />
      <Button type="submit" variant="secondary">
        {t('idea.filterSubmit')}
      </Button>
    </form>
  );
}

interface RowProps {
  idea: Idea;
  busy: boolean;
  props: IdeasViewProps;
  onTask: (idea: Idea) => void;
  onArchive: (idea: Idea) => void;
  /** Ticked ideas for batch production; absent when the caller may not create drafts. */
  selection?: { ids: string[]; toggle: (id: string) => void } | undefined;
}

function SelectCell({ idea, selection }: Pick<RowProps, 'idea' | 'selection'>) {
  const t = useT();
  if (!selection) return null;
  const text = [...idea.body].slice(0, 40).join('');
  return (
    <td className="p-2">
      <input
        type="checkbox"
        checked={selection.ids.includes(idea.id)}
        onChange={() => selection.toggle(idea.id)}
        aria-label={t('idea.batch.selectIdea', { text })}
      />
    </td>
  );
}

function Actions({ idea, busy, props, onTask, onArchive }: RowProps) {
  const t = useT();
  if (idea.status === 'converted' && props.boardHref)
    return (
      <a className="text-brand-700 underline" href={props.boardHref}>
        {t('idea.openBoard')}
      </a>
    );
  if (idea.status !== 'new' || !props.can.edit) return null;
  return (
    <div className="flex gap-2">
      {props.can.task ? (
        <Button disabled={busy} onClick={() => onTask(idea)}>
          {t('idea.toTask')}
        </Button>
      ) : null}
      <Button variant="secondary" disabled={busy} onClick={() => onArchive(idea)}>
        {t('idea.archive')}
      </Button>
    </div>
  );
}

function IdeaRow(row: RowProps) {
  const t = useT();
  const locale = useLocale();
  const { idea } = row;
  return (
    <tr data-testid="idea-row" className="border-t border-line align-top">
      <SelectCell idea={idea} selection={row.selection} />
      <td className="p-2" dir="auto">
        {idea.body}
        {idea.duplicate_of_id && idea.duplicate_score !== null ? (
          <span className="ms-2 text-sm text-danger-600">
            {t('idea.likelyDuplicate', { percent: scorePercent(idea.duplicate_score) })}
          </span>
        ) : null}
      </td>
      <td className="p-2">{idea.tags.join(t('common.listSeparator'))}</td>
      <td className="p-2">{t(`idea.priority.${idea.priority as 1}`)}</td>
      <td className="p-2" data-testid="idea-status">
        {t(`idea.status.${idea.status}`)}
      </td>
      <td className="p-2">{formatDate(new Date(idea.created_at), { locale })}</td>
      <td className="p-2">
        <Actions {...row} />
      </td>
    </tr>
  );
}

const HEADINGS = [
  'idea.body',
  'idea.tags',
  'idea.priority',
  'idea.status',
  'idea.createdAt',
  'idea.actions',
] as const;

function useIdeaActions() {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const run = async (step: Promise<Outcome<Idea>>, done: string) => {
    setBusy(true);
    const outcome = await step;
    setBusy(false);
    setNotice(outcome.ok ? done : assetProblemText(outcome, t));
    router.refresh();
  };
  return {
    router,
    busy,
    notice,
    toTask: (idea: Idea) => void run(ideaToTask(idea.id), t('idea.converted')),
    archive: (idea: Idea) => void run(archiveIdea(idea.id, idea.version), t('idea.archived')),
  };
}

function IdeaTable(row: Omit<RowProps, 'idea'>) {
  const t = useT();
  if (row.props.ideas.length === 0) return <p>{t('idea.empty')}</p>;
  return (
    <table className="w-full text-start text-sm">
      <caption className="sr-only">{t('idea.title')}</caption>
      <thead>
        <tr>
          {row.selection ? (
            <th scope="col" className="p-2 text-start font-semibold">
              {t('idea.batch.select')}
            </th>
          ) : null}
          {HEADINGS.map((key) => (
            <th key={key} scope="col" className="p-2 text-start font-semibold">
              {t(key)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {row.props.ideas.map((idea) => (
          <IdeaRow key={idea.id} {...row} idea={idea} />
        ))}
      </tbody>
    </table>
  );
}

function useSelection() {
  const [ids, setIds] = useState<string[]>([]);
  const toggle = (id: string) =>
    setIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  return { ids, toggle, clear: () => setIds([]) };
}

export function IdeasView(props: IdeasViewProps) {
  const { router, busy, notice, toTask, archive } = useIdeaActions();
  const selection = useSelection();
  const batch = props.can.create ? selection : undefined;
  const done = () => {
    selection.clear();
    router.refresh();
  };
  return (
    <div className="flex flex-col gap-4">
      {props.can.create && props.brands.length > 0 ? (
        <IdeaForm {...props} onSaved={() => router.refresh()} />
      ) : null}
      <StatusFilter status={props.status} />
      <p role="status" aria-live="polite">
        {notice}
      </p>
      <IdeaTable
        busy={busy}
        props={props}
        onTask={toTask}
        onArchive={archive}
        {...(batch ? { selection: batch } : {})}
      />
      {batch && props.ideas.length > 0 ? (
        <IdeaBatch selected={batch.ids} campaigns={props.campaigns} onDone={done} />
      ) : null}
    </div>
  );
}
