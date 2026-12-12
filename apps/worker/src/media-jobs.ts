// The worker's media job loop (T-516, ADR-010 §2): hands one queued media job at a time to the
// sandboxed runner (`services/media-worker`, no network) through MEDIA_JOBS_DIR and turns its
// outputs into assets; on only with MEDIA_JOBS_DIR and object storage.
import { runMediaJob, type MediaRunDeps } from '@lavin/api';
import type { Running } from '@lavin/events';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const IDLE_MS = 5_000;

export function mediaJobs(deps: MediaRunDeps | null, health: Health): Running | null {
  if (!deps) return null;
  return startLoop({
    step: () => runMediaJob(deps),
    idleMs: IDLE_MS,
    report: health.reporter('media-jobs'),
  });
}
