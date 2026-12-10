'use client';
// One EVAL run (T-410): status and progress, re-read from the API every 2 s while it is queued or
// running; the steps its status allows (pause/resume/cancel/retry, the API decides); the gate
// report, failures, diagnostics, agreement and a link to the labelling queue.
import { formatNumber } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { changeRun } from '../../app/(app)/eval/actions.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { isActive, type Agreement, type Run, type RunReport, type RunStep } from './eval-model.ts';
import { GatePanel } from './GatePanel.tsx';
import { RunInsights, type DiagnosticsResult } from './RunInsights.tsx';
import { useEvalAction } from './use-eval-action.ts';

const POLL_MS = 2_000;

export interface RunViewProps {
  run: Run;
  report: RunReport | null;
  diagnostics: DiagnosticsResult;
  agreement: Agreement | null;
  steps: RunStep[];
  canLabel: boolean;
}

function usePolling(active: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [active, router]);
}

function RunSteps({ run, steps }: { run: Run; steps: RunStep[] }) {
  const t = useT();
  const router = useRouter();
  const action = useEvalAction();
  if (steps.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {steps.map((step) => (
        <Button
          key={step}
          variant={step === 'cancel' ? 'danger' : 'secondary'}
          disabled={action.busy}
          onClick={() =>
            void action.run(
              () => changeRun(run.id, step),
              () => router.refresh(),
            )
          }
        >
          {t(`eval.step.${step}`)}
        </Button>
      ))}
      <p role="status" aria-live="polite">
        {action.notice}
      </p>
    </div>
  );
}

function RunSummary({ run }: { run: Run }) {
  const t = useT();
  const locale = useLocale();
  const { progress } = run;
  return (
    <dl className="grid grid-cols-2 gap-2 text-sm md:grid-cols-4">
      <dt className="font-medium">{t('eval.run.status')}</dt>
      <dd data-testid="run-status">{t(`eval.status.${run.status}`)}</dd>
      <dt className="font-medium">{t('eval.run.progressColumn')}</dt>
      <dd data-testid="run-progress">
        {t('eval.run.progress', {
          done: formatNumber(progress.done, locale),
          failed: formatNumber(progress.failed, locale),
          total: formatNumber(progress.total, locale),
        })}
      </dd>
      <dt className="font-medium">{t('eval.run.adapter')}</dt>
      <dd>{t(`eval.adapter.${run.target.adapter}`)}</dd>
      <dt className="font-medium">{t('eval.run.tokensUsed')}</dt>
      <dd>{formatNumber(run.tokens_used, locale)}</dd>
    </dl>
  );
}

export function RunView(props: RunViewProps) {
  const t = useT();
  const active = isActive(props.run.status);
  usePolling(active);
  return (
    <div className="flex flex-col gap-6">
      <RunSummary run={props.run} />
      <RunSteps run={props.run} steps={props.steps} />
      {props.canLabel && !active ? (
        <a href={`/eval/runs/${props.run.id}/labels`} className="text-brand-700 underline">
          {t('eval.label.open')}
        </a>
      ) : null}
      {props.report ? <GatePanel report={props.report} active={active} /> : null}
      {active ? null : <RunInsights diagnostics={props.diagnostics} agreement={props.agreement} />}
    </div>
  );
}
