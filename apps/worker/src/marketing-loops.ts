// The worker's hourly marketing loops: the attribution refresh (T-506) recomputes the credits of
// each tenant with `feature.marketing.attribution` on, so the ROI and campaign pages read credits
// at most an hour old; the experiment sweep (T-510) stops running A/B experiments whose maximum
// duration has passed (with no winner unless their sample is reached). The SEO audit (T-512)
// re-runs on every change that can alter a public page. Nurture (T-514): the runner takes due
// enrolments every minute (at once again while a full batch was due); trigger events enrol.
// Ad platform connectors (T-508): every 15 minutes the due ones are pulled (each at most every
// 6 hours, failures back off); it needs the KEK, so it runs only with the channel senders' deps.
// The ERP sync (T-509, sales) shares that wiring: it also needs the KEK and the internal hosts, as
// does the ERP write sender (T-553), which sends approved requests every 30 seconds.
import {
  pullAdConnectors,
  type AdPullDeps,
  sendErpWrites,
  syncErpConnectors,
  type ErpSyncDeps,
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
const AD_PULL_IDLE_MS = 15 * 60_000;

/** The ERP sync (T-509): every minute the due connectors are read (each every `interval_minutes`,
 * failures back off); it needs the KEK, like the ad pull. */
export function erpSync(deps: ErpSyncDeps | null, health: Health): Running | null {
  if (!deps) return null;
  return startLoop({
    step: async () => {
      await syncErpConnectors(deps);
      return false;
    },
    idleMs: 60_000,
    report: health.reporter('erp-sync'),
  });
}

/** The ERP write sender (T-553): approved requests, each sent once (a full batch: again at once). */
export function erpWriteSender(deps: ErpSyncDeps | null, health: Health): Running | null {
  if (!deps) return null;
  return startLoop({
    step: async () => (await sendErpWrites(deps)) === 10,
    idleMs: 30_000,
    report: health.reporter('erp-write'),
  });
}

export function adConnectorPull(deps: AdPullDeps | null, health: Health): Running | null {
  if (!deps) return null;
  return startLoop({
    step: async () => (await pullAdConnectors(deps)) === 20,
    idleMs: AD_PULL_IDLE_MS,
    report: health.reporter('ad-connector-pull'),
  });
}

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
