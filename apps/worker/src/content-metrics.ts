// The worker's content metrics loop (T-327): every 15 minutes the performance of each content
// target published in the last 90 days is collected with its provenance (`collectContentMetrics`
// in the marketing module). It needs only the database, so it runs without the workflow engine.
import { collectContentMetrics } from '@lavin/api';
import type { Running } from '@lavin/events';
import type pg from 'pg';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const METRICS_IDLE_MS = 15 * 60_000;

export function contentMetrics(
  resources: { lavin: pg.Pool; tenantId: string },
  health: Health,
): Running {
  const deps = { pool: resources.lavin, tenantId: resources.tenantId };
  return startLoop({
    step: () => collectContentMetrics(deps),
    idleMs: METRICS_IDLE_MS,
    report: health.reporter('content-metrics'),
  });
}
