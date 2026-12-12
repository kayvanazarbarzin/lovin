// Reads the tenant's smart publishing rule (kept apart from the schema: values.ts imports the
// catalog, which imports the schema).
import { SMART_PUBLISH_DEFAULT, SMART_PUBLISH_KEY, smartPublishSchema } from './smart-publish.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** The active `content.smart_publish` value, else the default. */
export async function readSmartPublish(db: Database, tenantId: string) {
  const values = await activeValues(db, tenantId, 'prod', [SMART_PUBLISH_KEY]);
  const parsed = smartPublishSchema.safeParse(values.get(SMART_PUBLISH_KEY)?.value);
  return parsed.success ? parsed.data : SMART_PUBLISH_DEFAULT;
}
