// The worker's campaign run loop (T-325): due touchpoints of approved campaigns with approved
// content become a broadcast to their segment or a content publication (`runDueTouchpoints` in the
// marketing module). Campaigns are approved only through the workflow engine, so the loop runs
// with it, next to the publish loop that posts the publications.
import { runDueTouchpoints } from '@lavin/api';
import type { Running } from '@lavin/events';
import type { FlowableClient } from '@lavin/workflow-facade';
import type pg from 'pg';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const RUN_IDLE_MS = 5_000;

export function campaignRun(
  resources: { lavin: pg.Pool; tenantId: string; flowable: FlowableClient | null },
  health: Health,
): Running | null {
  if (!resources.flowable) return null;
  const deps = { pool: resources.lavin, tenantId: resources.tenantId };
  return startLoop({
    step: () => runDueTouchpoints(deps),
    idleMs: RUN_IDLE_MS,
    report: health.reporter('campaign-run'),
  });
}
