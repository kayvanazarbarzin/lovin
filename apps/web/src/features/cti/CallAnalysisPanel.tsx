'use client';
// The call's AI analysis on the transcript review page (T-523, CTI-008 / AI-009): summary, sentiment
// and complaint label with the model and prompt version they came from. A complaint is only a
// suggestion: a case opens when the person presses "open a case" (the API also needs
// support.case.create), or the suggestion is dismissed; both are audited by the API.
import type { MessageKey } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { decideCallAnalysis } from '../../app/(app)/cti/transcripts/actions.ts';
import { problemKey } from '../../lib/problems.ts';
import { settled } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import {
  awaitsDecision,
  type CallAnalysis,
  type CallAnalysisDecision,
} from './call-analysis-model.ts';

const PROBLEMS: Readonly<Record<string, MessageKey>> = {
  VERSION_CONFLICT: 'callAnalysis.problem.conflict',
  ALREADY_DECIDED: 'callAnalysis.problem.decided',
  CALL_ALREADY_LINKED: 'callAnalysis.problem.linked',
  ANALYSIS_NOT_READY: 'callAnalysis.problem.notReady',
  NO_COMPLAINT: 'callAnalysis.problem.noComplaint',
};

const DECIDED = {
  case_opened: 'callAnalysis.caseOpened',
  dismissed: 'callAnalysis.dismissed',
} as const;

function useDecision(analysis: CallAnalysis) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const decide = async (decision: CallAnalysisDecision) => {
    setBusy(true);
    setNotice('');
    const outcome = await settled(
      decideCallAnalysis(analysis.id, { version: analysis.version, decision }),
    );
    setBusy(false);
    if (!outcome.ok) return setNotice(t(problemKey(PROBLEMS, outcome)));
    setNotice(t(decision === 'open_case' ? DECIDED.case_opened : DECIDED.dismissed));
    router.refresh();
  };
  return { busy, notice, decide };
}

function Decision({ analysis }: { analysis: CallAnalysis }) {
  const t = useT();
  const { busy, notice, decide } = useDecision(analysis);
  return (
    <div className="flex flex-col gap-2">
      {awaitsDecision(analysis) ? (
        <>
          <p role="note">{t('callAnalysis.suggestion')}</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => void decide('open_case')}>
              {t('callAnalysis.openCase')}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => void decide('dismiss')}>
              {t('callAnalysis.dismiss')}
            </Button>
          </div>
        </>
      ) : null}
      {analysis.decision && !notice ? <p>{t(DECIDED[analysis.decision])}</p> : null}
      <p role="status" aria-live="polite">
        {notice}
      </p>
    </div>
  );
}

function Labels({ analysis }: { analysis: CallAnalysis }) {
  const t = useT();
  return (
    <>
      <p dir="auto">{analysis.summary}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="font-semibold">{t('callAnalysis.sentiment')}</dt>
        <dd>{t(`callAnalysis.sentiment.${analysis.sentiment ?? 'neutral'}`)}</dd>
        <dt className="font-semibold">{t('callAnalysis.complaint')}</dt>
        <dd>
          {t(analysis.complaint ? 'callAnalysis.complaint.yes' : 'callAnalysis.complaint.no')}
        </dd>
      </dl>
      <p className="text-xs">
        {t('callAnalysis.provenance', {
          model: analysis.model_version ?? '—',
          prompt: analysis.prompt_version ?? '—',
          version: analysis.transcript_version,
        })}
      </p>
    </>
  );
}

export function CallAnalysisPanel({ analysis }: { analysis: CallAnalysis }) {
  const t = useT();
  const waiting = analysis.status === 'failed' ? 'callAnalysis.failed' : 'callAnalysis.waiting';
  return (
    <section
      aria-labelledby="call-analysis"
      className="flex flex-col gap-2 rounded-control border border-line bg-surface p-3"
    >
      <h2 id="call-analysis">{t('callAnalysis.title')}</h2>
      {analysis.status === 'done' ? <Labels analysis={analysis} /> : <p>{t(waiting)}</p>}
      <Decision analysis={analysis} />
    </section>
  );
}
