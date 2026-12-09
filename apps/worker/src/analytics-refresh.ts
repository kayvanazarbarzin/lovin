// The worker's analytics refresh (T-328, ADR-008 §3): the materialized views of migration 0057 are
// refreshed every 15 minutes and, debounced, shortly after lead or campaign changes — a burst of
// events (a CRM import) costs one refresh. Refreshes run CONCURRENTLY, so reports never wait.
import {
  refreshMarketingAnalytics,
  refreshSalesAnalytics,
  type ConsumerDefinition,
} from '@lavin/api';
import type { Running } from '@lavin/events';
import type pg from 'pg';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const SCHEDULE_MS = 15 * 60_000;
export const DEBOUNCE_MS = 30_000;
export const ANALYTICS_EVENTS = [
  'crm.lead.changed.v1',
  'marketing.campaign.created.v1',
  'marketing.campaign.updated.v1',
];

/** Calls `wake` once, `delayMs` after the first of a burst of nudges. */
export function debounced(wake: () => void, delayMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    nudge() {
      timer ??= setTimeout(() => {
        timer = undefined;
        wake();
      }, delayMs);
    },
    cancel() {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}

export function analyticsRefresh(
  resources: { lavin: pg.Pool },
  health: Health,
): { job: Running; consumer: ConsumerDefinition } {
  let changed = false;
  const loop = startLoop({
    step: async () => {
      changed = false;
      await refreshSalesAnalytics(resources.lavin);
      await refreshMarketingAnalytics(resources.lavin);
      return changed; // a change during the refresh: refresh again at once
    },
    idleMs: SCHEDULE_MS,
    report: health.reporter('analytics-refresh'),
  });
  const timer = debounced(loop.wake, DEBOUNCE_MS);
  return {
    job: {
      async stop() {
        timer.cancel();
        await loop.stop();
      },
    },
    consumer: {
      consumer: 'analytics-changes',
      eventTypes: ANALYTICS_EVENTS,
      handler: () => {
        changed = true;
        timer.nudge();
        return Promise.resolve();
      },
    },
  };
}
