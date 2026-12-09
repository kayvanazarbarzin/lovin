// `ops.log_level` applied without restart (T-351): at boot and whenever any process activates a new
// version (`setting.changed.v1` through the bus). Fastify's logger takes a new level at runtime.
import type { EventHandler } from '@lavin/events';
import { LOG_LEVEL_KEY, readOpsSettings } from '@lavin/settings';

type Database = Parameters<typeof readOpsSettings>[0];
export const SETTING_CHANGED_EVENT = 'setting.changed.v1';

export async function applyLogLevel(db: Database, logger: { level: string }) {
  logger.level = (await readOpsSettings(db)).logLevel;
}

export function onLogLevelChanged(db: Database, logger: { level: string }): EventHandler {
  return async (event) => {
    if (event.event_type !== SETTING_CHANGED_EVENT) return;
    if (event.payload['key'] === LOG_LEVEL_KEY) await applyLogLevel(db, logger);
  };
}
