// The worker's publish loop (T-324): at a review's publication time each scheduled publication
// becomes a native channel post or a manual handoff, and receipts of posts in flight are applied
// (`publishDueContent` in the content module). It needs the workflow engine, which also closes a
// review's publish step once every publication is done; a second loop retries, once a minute, the
// closes that failed (`retryPublishCloses`, T-324b).
import { publishDueContent, retryPublishCloses } from '@lavin/api';
import type { Running } from '@lavin/events';
import type { FlowableClient } from '@lavin/workflow-facade';
import type pg from 'pg';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const PUBLISH_IDLE_MS = 5_000;
const CLOSE_RETRY_IDLE_MS = 60_000;

export function contentPublishing(
  resources: { lavin: pg.Pool; tenantId: string; flowable: FlowableClient | null },
  health: Health,
): Running | null {
  const { flowable } = resources;
  if (!flowable) return null;
  const deps = { pool: resources.lavin, tenantId: resources.tenantId, engine: flowable };
  const loops = [
    startLoop({
      step: () => publishDueContent(deps),
      idleMs: PUBLISH_IDLE_MS,
      report: health.reporter('content-publish'),
    }),
    startLoop({
      step: () => retryPublishCloses(deps),
      idleMs: CLOSE_RETRY_IDLE_MS,
      report: health.reporter('content-publish-close'),
    }),
  ];
  return {
    stop: async () => {
      await Promise.all(loops.map((loop) => loop.stop()));
    },
  };
}
