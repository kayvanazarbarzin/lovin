// Plugin event delivery (T-546): posts the due rows of evnt.plugin_delivery, signed with the
// tenant's event key (sealed in conf.secret_ref, so it needs the KEK). Without LAVIN_KEK_FILE the
// job still runs, but a step that finds work fails, so the health endpoint shows the job failing
// only where a plugin is waiting for events.
import { contextKeys, deliverPluginEvent, type PluginEventDeliveryDeps } from '@lavin/api';
import type { Running } from '@lavin/events';
import { loadKek } from '@lavin/settings';
import type pg from 'pg';
import type { WorkerConfig } from './config.ts';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const IDLE_MS = 2_000;
const NO_KEK = 'LAVIN_KEK_FILE is not set: plugin events cannot be signed';

export async function pluginEventDeps(
  config: WorkerConfig,
  lavin: pg.Pool,
): Promise<PluginEventDeliveryDeps> {
  if (!config.kekFile) return { pool: lavin, eventKey: () => Promise.reject(new Error(NO_KEK)) };
  const keys = contextKeys(lavin, await loadKek(config.kekFile));
  return { pool: lavin, eventKey: keys.eventKey };
}

export function pluginEvents(deps: PluginEventDeliveryDeps, health: Health): Running {
  return startLoop({
    step: () => deliverPluginEvent(deps),
    idleMs: IDLE_MS,
    report: health.reporter('plugin-events'),
  });
}
