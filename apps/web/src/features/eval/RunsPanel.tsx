'use client';
// A suite's newest runs (T-410) and, for `eval.run.start`, a form that starts one: `fixture` with a
// JSON file of recorded answers, or `local_chat` / `channel_stub` / `call_analysis` (T-523) with an
// optional prompt version.
import { formatDate, formatNumber } from '@lavin/i18n';
import { Input } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { startRun } from '../../app/(app)/eval/actions.ts';
import { FormShell } from '../marketing/FormShell.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { SelectField } from '../shell/SelectField.tsx';
import { ADAPTERS, fixtureAnswers, type Adapter, type Run } from './eval-model.ts';
import { FileField } from './FileField.tsx';
import { useEvalAction } from './use-eval-action.ts';

function useStart(suiteId: string) {
  const t = useT();
  const router = useRouter();
  const action = useEvalAction();
  const start = async (input: {
    adapter: Adapter;
    file: File | null;
    prompt: string;
    tokens: string;
  }) => {
    let target: Record<string, unknown> = { adapter: input.adapter };
    if (input.adapter === 'fixture') {
      const answers = input.file ? fixtureAnswers(await input.file.text()) : null;
      if (!answers) return action.setNotice(t('eval.problem.answers'));
      target = { ...target, answers };
    } else if (input.prompt.trim()) target = { ...target, prompt_version_id: input.prompt.trim() };
    const tokens = Number(input.tokens) || undefined;
    await action.run(
      () => startRun({ suiteId, target, ...(tokens ? { tokens } : {}) }),
      (run) => router.push(`/eval/runs/${run.id}`),
    );
  };
  return { action, start };
}

/** Recorded answers for a fixture run; the prompt version under test for the chat targets. */
function TargetField(props: {
  adapter: Adapter;
  prompt: string;
  onPrompt: (value: string) => void;
  onFile: (file: File | null) => void;
}) {
  const t = useT();
  if (props.adapter === 'fixture')
    return (
      <FileField
        label={t('eval.run.answers')}
        hint={t('eval.run.answersHint')}
        accept=".json,application/json"
        onFile={props.onFile}
      />
    );
  return (
    <Input
      label={t('eval.run.prompt')}
      dir="ltr"
      value={props.prompt}
      onChange={(event) => props.onPrompt(event.target.value)}
    />
  );
}

function StartRunForm({ suiteId }: { suiteId: string }) {
  const t = useT();
  const { action, start } = useStart(suiteId);
  const [adapter, setAdapter] = useState<Adapter>('fixture');
  const [file, setFile] = useState<File | null>(null);
  const [prompt, setPrompt] = useState('');
  const [tokens, setTokens] = useState('');
  return (
    <FormShell
      label={t('eval.run.new')}
      submit={t('eval.run.start')}
      busy={action.busy}
      notice={action.notice}
      onSubmit={() => void start({ adapter, file, prompt, tokens })}
    >
      <SelectField
        label={t('eval.run.adapter')}
        value={adapter}
        options={ADAPTERS.map((value) => ({ value, label: t(`eval.adapter.${value}`) }))}
        onChange={(value) => setAdapter(value as Adapter)}
      />
      <TargetField adapter={adapter} prompt={prompt} onPrompt={setPrompt} onFile={setFile} />
      <Input
        label={t('eval.run.tokens')}
        type="number"
        min={1}
        value={tokens}
        onChange={(event) => setTokens(event.target.value)}
      />
    </FormShell>
  );
}

function RunTable({ runs }: { runs: Run[] }) {
  const t = useT();
  const locale = useLocale();
  return (
    <table className="w-full text-sm">
      <caption className="text-start font-semibold">{t('eval.run.list')}</caption>
      <thead>
        <tr className="border-b border-line">
          <th className="p-2 text-start">{t('eval.run.created')}</th>
          <th className="p-2 text-start">{t('eval.run.adapter')}</th>
          <th className="p-2 text-start">{t('eval.run.status')}</th>
          <th className="p-2 text-start">{t('eval.run.progressColumn')}</th>
        </tr>
      </thead>
      <tbody>
        {runs.map((run) => (
          <tr key={run.id} className="border-b border-line">
            <td className="p-2">
              <a href={`/eval/runs/${run.id}`} className="text-brand-700 underline">
                {formatDate(new Date(run.created_at), { locale, withTime: true })}
              </a>
            </td>
            <td className="p-2">{t(`eval.adapter.${run.target.adapter}`)}</td>
            <td className="p-2">{t(`eval.status.${run.status}`)}</td>
            <td className="p-2">
              {formatNumber(run.progress.done + run.progress.failed, locale)} /{' '}
              {formatNumber(run.progress.total, locale)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function RunsPanel(props: { suiteId: string; runs: Run[]; canStart: boolean }) {
  const t = useT();
  return (
    <section className="flex flex-col gap-3" aria-labelledby="eval-runs">
      <h2 id="eval-runs" className="text-lg font-semibold">
        {t('eval.run.title')}
      </h2>
      {props.canStart ? <StartRunForm suiteId={props.suiteId} /> : null}
      {props.runs.length ? <RunTable runs={props.runs} /> : <p>{t('eval.run.empty')}</p>}
    </section>
  );
}
