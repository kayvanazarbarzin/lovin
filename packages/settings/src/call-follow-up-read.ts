// Reads the tenant's call follow-up rules (kept apart from the schema: values.ts imports the
// catalog, which imports the schema).
import {
  CALL_FOLLOW_UP_DEFAULT,
  CALL_FOLLOW_UP_KEY,
  callFollowUpSchema,
} from './call-follow-up.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** The active `cti.follow_up` value, else the default. */
export async function readCallFollowUp(db: Database, tenantId: string) {
  const values = await activeValues(db, tenantId, 'prod', [CALL_FOLLOW_UP_KEY]);
  const parsed = callFollowUpSchema.safeParse(values.get(CALL_FOLLOW_UP_KEY)?.value);
  return parsed.success ? parsed.data : CALL_FOLLOW_UP_DEFAULT;
}
