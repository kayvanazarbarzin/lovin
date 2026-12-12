// Reads the monitor notice policy (kept apart from the schema: values.ts imports the catalog).
import { MONITOR_NOTICE_KEY, monitorNoticeSchema } from './call-monitor.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** Whether the agent is notified of a monitor session; true unless the tenant turned it off. */
export async function readMonitorNotice(db: Database, tenantId: string) {
  const values = await activeValues(db, tenantId, 'prod', [MONITOR_NOTICE_KEY]);
  const parsed = monitorNoticeSchema.safeParse(values.get(MONITOR_NOTICE_KEY)?.value);
  return parsed.success ? parsed.data : true;
}
