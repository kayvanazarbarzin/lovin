// The worker's attribution refresh (T-506): every hour it recomputes the attribution credits of
// each tenant with `feature.marketing.attribution` on (`refreshAllAttribution` in the marketing
// module), so the ROI and campaign pages read credits at most an hour old without a click.
import { refreshAllAttribution } from '@lavin/api';
import type { Running } from '@lavin/events';
import type pg from 'pg';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const REFRESH_IDLE_MS = 60 * 60_000;

export function attributionRefresh(resources: { lavin: pg.Pool }, health: Health): Running {
  return startLoop({
    step: async () => {
      await refreshAllAttribution(resources.lavin);
      return false;
    },
    idleMs: REFRESH_IDLE_MS,
    report: health.reporter('attribution-refresh'),
  });
}
