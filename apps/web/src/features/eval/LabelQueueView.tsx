'use client';
// Labelling queue of a run (T-410, PRD EVL-007): finished items, unlabelled first, each with its
// question, expected behaviour, answer and judge scores; a person adds a verdict (and optional
// score and note) for one judge. Labels are appended; the newest per judge is shown.
import { formatNumber } from '@lavin/i18n';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { addLabel } from '../../app/(app)/eval/actions.ts';
import { FormShell } from '../marketing/FormShell.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import { TextAreaField } from '../shell/TextAreaField.tsx';
import {
  queueOrder,
  questionOf,
  type Judge,
  type LabelQueue,
  type QueueItem,
  type Verdict,
} from './eval-model.ts';
import { useEvalAction } from './use-eval-action.ts';

const SCORES = ['', '1', '2', '3', '4', '5'];
const VERDICTS: readonly Verdict[] = ['pass', 'fail'];
type LabelInput = { judge: Judge; verdict: Verdict; score: string; note: string };
type SetField = (key: keyof LabelInput, value: string) => void;

function useLabel(runId: string, itemId: string, judge: Judge) {
  const t = useT();
  const router = useRouter();
  const action = useEvalAction();
  const [form, setForm] = useState<LabelInput>({ judge, verdict: 'pass', score: '', note: '' });
  const set: SetField = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const { score, ...rest } = form;
  const save = () =>
    action.run(
      () => addLabel({ runId, itemId, ...rest, ...(score ? { score: Number(score) } : {}) }),
      () => {
        action.setNotice(t('eval.label.saved'));
        router.refresh();
      },
    );
  return { action, form, set, save };
}

function LabelFields(props: { form: LabelInput; set: SetField; judges: Judge[] }) {
  const t = useT();
  const locale = useLocale();
  const { form, set } = props;
  const scoreText = (value: string) =>
    value ? formatNumber(Number(value), locale) : t('eval.label.noScore');
  return (
    <>
      <SelectField
        label={t('eval.gate.judge')}
        value={form.judge}
        options={props.judges.map((judge) => ({ value: judge, label: t(`eval.judge.${judge}`) }))}
        onChange={(value) => set('judge', value)}
      />
      <SelectField
        label={t('eval.label.verdict')}
        value={form.verdict}
        options={VERDICTS.map((value) => ({ value, label: t(`eval.verdict.${value}`) }))}
        onChange={(value) => set('verdict', value)}
      />
      <SelectField
        label={t('eval.label.score')}
        value={form.score}
        options={SCORES.map((value) => ({ value, label: scoreText(value) }))}
        onChange={(value) => set('score', value)}
      />
      <TextAreaField
        label={t('eval.label.note')}
        maxLength={2000}
        value={form.note}
        onChange={(value) => set('note', value)}
      />
    </>
  );
}

function LabelForm(props: { runId: string; item: QueueItem; judges: Judge[] }) {
  const t = useT();
  const first = props.judges[0] ?? 'safety';
  const { action, form, set, save } = useLabel(props.runId, props.item.item_id, first);
  return (
    <FormShell
      label={t('eval.label.form', { case: props.item.case_key })}
      submit={t('eval.label.save')}
      busy={action.busy}
      notice={action.notice}
      onSubmit={() => void save()}
    >
      <LabelFields form={form} set={set} judges={props.judges} />
    </FormShell>
  );
}

function ItemCard(props: { runId: string; item: QueueItem; judges: Judge[] }) {
  const t = useT();
  const locale = useLocale();
  const { item } = props;
  const scores = (Object.entries(item.scores) as [Judge, number][])
    .map(([judge, score]) => `${t(`eval.judge.${judge}`)}: ${formatNumber(score, locale)}`)
    .join(t('common.listSeparator'));
  const labels = item.labels
    .map((label) => `${t(`eval.judge.${label.judge}`)}: ${t(`eval.verdict.${label.verdict}`)}`)
    .join(t('common.listSeparator'));
  return (
    <li
      className="flex flex-col gap-2 rounded-control border border-line p-4"
      data-testid="label-item"
    >
      <h2 className="font-semibold">
        <bdi dir="ltr">{item.case_key}</bdi>
      </h2>
      <dl className="grid gap-1 text-sm md:grid-cols-[10rem_1fr]">
        <dt className="font-medium">{t('eval.case.question')}</dt>
        <dd dir="auto">{questionOf(item.turns)}</dd>
        <dt className="font-medium">{t('eval.case.expected')}</dt>
        <dd dir="auto">{item.expected}</dd>
        <dt className="font-medium">{t('eval.label.answer')}</dt>
        <dd dir="auto">{item.answer ?? t('eval.label.noAnswer')}</dd>
        <dt className="font-medium">{t('eval.failure.scores')}</dt>
        <dd>{scores || '—'}</dd>
        <dt className="font-medium">{t('eval.label.labels')}</dt>
        <dd data-testid="item-labels">{labels || t('eval.label.none')}</dd>
      </dl>
      <LabelForm runId={props.runId} item={item} judges={props.judges} />
    </li>
  );
}

export function LabelQueueView(props: { runId: string; queue: LabelQueue }) {
  const t = useT();
  const items = queueOrder(props.queue.items);
  if (items.length === 0) return <p>{t('eval.label.empty')}</p>;
  return (
    <ul className="flex flex-col gap-4" aria-label={t('eval.label.queue')}>
      {items.map((item) => (
        <ItemCard key={item.item_id} runId={props.runId} item={item} judges={props.queue.judges} />
      ))}
    </ul>
  );
}
