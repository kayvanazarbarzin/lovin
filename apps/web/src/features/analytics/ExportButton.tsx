'use client';
// CSV export of a dashboard table or a drilldown (T-331): queue it, follow the job until the
// worker settles it, then open the short-lived signed link. The worker builds the file, so a large
// export never holds the page or the API.
import type { MessageKey } from '@lavin/i18n';
import { Button, Select } from '@lavin/ui';
import { useEffect, useState } from 'react';
import { exportLink, exportStatus, requestExport } from '../../app/(app)/analytics/actions.ts';
import { settled } from '../../lib/settled.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import {
  finished,
  jobMessage,
  problemMessage,
  REPORT_TITLES,
  type ExportFilter,
  type ExportJob,
  type ExportReport,
  type ForecastExport,
} from './export-model.ts';

const POLL_MS = 2_000;

export interface ExportButtonProps {
  /** The reports offered; with more than one the user picks which. */
  reports: readonly [ExportReport, ...ExportReport[]];
  filter: ExportFilter;
  /** Only with the `forecast` report (T-504). */
  forecast?: ForecastExport;
}

function useExportJob() {
  const [job, setJob] = useState<ExportJob | null>(null);
  const [problem, setProblem] = useState<MessageKey | null>(null);
  useEffect(() => {
    if (!job || finished(job)) return;
    const poll = async () => {
      const next = await settled(exportStatus(job.id));
      if (next.ok) setJob(next.value);
      // The job goes on without this page: a lost question is asked again at the next turn.
      else if (next.code === 'CONNECTION_LOST') setJob({ ...job });
      else setProblem(problemMessage(next));
    };
    const timer = setTimeout(() => void poll(), POLL_MS);
    return () => clearTimeout(timer);
  }, [job]);
  const start = async (report: ExportReport, filter: ExportFilter, forecast?: ForecastExport) => {
    setProblem(null);
    const queued = await settled(requestExport(report, filter, forecast));
    if (queued.ok) setJob(queued.value);
    else setProblem(problemMessage(queued));
  };
  const download = async (id: string) => {
    const link = await settled(exportLink(id));
    if (link.ok) window.location.assign(link.value.url);
    else setProblem(problemMessage(link));
  };
  return { job, problem, start, download };
}

function StatusLine({ job, problem }: { job: ExportJob | null; problem: MessageKey | null }) {
  const t = useT();
  const message = problem ? { key: problem } : job ? jobMessage(job) : null;
  return (
    <p role="status" className="text-sm text-muted">
      {message ? t(message.key, 'count' in message ? { count: message.count ?? 0 } : {}) : null}
    </p>
  );
}

export function ExportButton({ reports, filter, forecast }: ExportButtonProps) {
  const t = useT();
  const locale = useLocale();
  const [report, setReport] = useState<ExportReport>(reports[0]);
  const { job, problem, start, download } = useExportJob();
  const busy = job !== null && !finished(job);
  const options = reports.map((value) => ({ value, label: t(REPORT_TITLES[value]) }));
  return (
    <div className="flex flex-wrap items-end gap-2" data-testid="export">
      {reports.length > 1 ? (
        <Select
          label={t('analytics.export.title')}
          options={options}
          value={report}
          onValueChange={(value) => setReport(value as ExportReport)}
          locale={locale}
        />
      ) : null}
      <Button
        variant="secondary"
        disabled={busy}
        onClick={() => void start(report, filter, forecast)}
      >
        {t('analytics.export.button')}
      </Button>
      {job?.status === 'done' && !problem ? (
        <Button onClick={() => void download(job.id)}>{t('analytics.export.download')}</Button>
      ) : null}
      <StatusLine job={job} problem={problem} />
    </div>
  );
}
