// The worker's forecast snapshot loop (T-504): every hour it rewrites this week's snapshot of each
// running quota (`takeForecastSnapshots` in the sales module), so each owner keeps one row per
// week holding the week's last figures, for the forecast trend line.
import { takeForecastSnapshots } from '@lavin/api';
import type { Running } from '@lavin/events';
import type pg from 'pg';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const SNAPSHOT_IDLE_MS = 60 * 60_000;

export function forecastSnapshots(resources: { lavin: pg.Pool }, health: Health): Running {
  return startLoop({
    step: async () => {
      await takeForecastSnapshots(resources.lavin);
      return false;
    },
    idleMs: SNAPSHOT_IDLE_MS,
    report: health.reporter('forecast-snapshot'),
  });
}
