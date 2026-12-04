// Reads the tenant's broadcast frequency cap (kept apart from the schema: values.ts imports the
// catalog, which imports the schema).
import { BROADCAST_CAP_DEFAULT, BROADCAST_CAP_KEY, broadcastCapSchema } from './broadcast-cap.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** The active cap, else the default. */
export async function readBroadcastCap(db: Database, tenantId: string) {
  const values = await activeValues(db, tenantId, 'prod', [BROADCAST_CAP_KEY]);
  const parsed = broadcastCapSchema.safeParse(values.get(BROADCAST_CAP_KEY)?.value);
  return parsed.success ? parsed.data : BROADCAST_CAP_DEFAULT;
}
