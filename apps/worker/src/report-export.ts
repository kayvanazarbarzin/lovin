// CSV exports of the dashboard (T-331): the loop takes queued exports one by one and, when none is
// waiting, removes the files of expired ones. Runs only with object storage.
import { exportPendingReports, type ExportJobDeps } from '@lavin/api';
import type { Running } from '@lavin/events';
import { readWorkerConcurrency } from '@lavin/settings';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const EXPORT_IDLE_MS = 2_000;

export function reportExports(deps: ExportJobDeps | null, health: Health): Running | null {
  if (!deps) return null;
  return startLoop({
    step: () => exportPendingReports(deps),
    parallel: async () => (await readWorkerConcurrency(deps.pool)).export,
    idleMs: EXPORT_IDLE_MS,
    report: health.reporter('report-export'),
  });
}
