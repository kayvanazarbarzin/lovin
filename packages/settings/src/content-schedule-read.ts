// Reads the tenant's content schedule freeze (kept apart from the definition: values.ts imports the
// catalog, which imports the definition).
import {
  SCHEDULE_FREEZE_DEFAULT,
  SCHEDULE_FREEZE_KEY,
  scheduleFreezeSchema,
} from './content-schedule.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** Freeze window in hours: the active value, else the default. */
export async function readScheduleFreezeHours(db: Database, tenantId: string) {
  const values = await activeValues(db, tenantId, 'prod', [SCHEDULE_FREEZE_KEY]);
  const parsed = scheduleFreezeSchema.safeParse(values.get(SCHEDULE_FREEZE_KEY)?.value);
  return parsed.success ? parsed.data : SCHEDULE_FREEZE_DEFAULT;
}
