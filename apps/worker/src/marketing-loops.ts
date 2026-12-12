// The worker's hourly marketing loops: the attribution refresh (T-506) recomputes the credits of
// each tenant with `feature.marketing.attribution` on, so the ROI and campaign pages read credits
// at most an hour old; the experiment sweep (T-510) stops running A/B experiments whose maximum
// duration has passed (with no winner unless their sample is reached). The SEO audit (T-512)
// re-runs on every change that can alter a public page. Nurture (T-514): the runner takes due
// enrolments every minute (at once again while a full batch was due); trigger events enrol.
import {
  NURTURE_TRIGGERS,
  nurtureEnrollConsumer,
  refreshAllAttribution,
  runNurture,
  SEO_EVENTS,
  seoAuditConsumer,
  stopDueExperiments,
  type ConsumerDefinition,
} from '@lavin/api';
import type { Running } from '@lavin/events';
import type pg from 'pg';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const IDLE_MS = 60 * 60_000;

export function marketingLoops(
  resources: { lavin: pg.Pool; webUrl: string },
  health: Health,
): Running[] {
  const hourly = (name: string, step: () => Promise<unknown>) =>
    startLoop({
      step: async () => {
        await step();
        return false;
      },
      idleMs: IDLE_MS,
      report: health.reporter(name),
    });
  return [
    hourly('attribution-refresh', () => refreshAllAttribution(resources.lavin)),
    hourly('experiment-stop', () => stopDueExperiments(resources.lavin)),
    startLoop({
      step: async () => (await runNurture(resources.lavin, { webUrl: resources.webUrl })) >= 50,
      idleMs: 60_000,
      report: health.reporter('nurture-runner'),
    }),
  ];
}

export const marketingConsumers = (resources: { webUrl: string }): ConsumerDefinition[] => [
  { consumer: 'seo-audit', eventTypes: SEO_EVENTS, handler: seoAuditConsumer(resources.webUrl) },
  {
    consumer: 'nurture-enroll',
    eventTypes: [...NURTURE_TRIGGERS],
    handler: nurtureEnrollConsumer(),
  },
];
