// Reads the tenant's quiet hours (kept apart from the schema: values.ts imports the catalog).
import { QUIET_HOURS_KEY, quietHoursSchema } from './marketing.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** The active quiet hours, or null when unset or invalid. */
export async function readQuietHours(db: Database, tenantId: string) {
  const values = await activeValues(db, tenantId, 'prod', [QUIET_HOURS_KEY]);
  const parsed = quietHoursSchema.safeParse(values.get(QUIET_HOURS_KEY)?.value);
  return parsed.success ? parsed.data : null;
}
