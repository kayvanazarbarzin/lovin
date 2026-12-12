// The worker's production evaluation loop (T-524): samples the production exchanges the AI gateway
// keeps and starts the production suite's scheduled runs (`runProductionEval` in apps/api). It needs
// only the database. A backlog is read batch after batch; otherwise it looks every minute. A suite
// that cannot start its run fails the step (logged, backed off) until the setting is fixed.
import { runProductionEval } from '@lavin/api';
import type { Running } from '@lavin/events';
import type pg from 'pg';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const PRODUCTION_IDLE_MS = 60_000;

export function productionEval(
  resources: { lavin: pg.Pool; tenantId: string },
  health: Health,
): Running {
  const deps = { pool: resources.lavin, tenantId: resources.tenantId };
  return startLoop({
    step: () => runProductionEval(deps),
    idleMs: PRODUCTION_IDLE_MS,
    report: health.reporter('production-eval'),
  });
}
