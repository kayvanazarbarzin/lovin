// Reads the tenant's attribution settings (kept apart from the schema: values.ts imports the
// catalog, which imports the schema).
import { ATTRIBUTION_DEFAULT, ATTRIBUTION_KEY, attributionSchema } from './marketing.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** The active lookback window and half-life, else the defaults. */
export async function readAttributionSettings(db: Database, tenantId: string) {
  const values = await activeValues(db, tenantId, 'prod', [ATTRIBUTION_KEY]);
  const parsed = attributionSchema.safeParse(values.get(ATTRIBUTION_KEY)?.value);
  return parsed.success ? parsed.data : ATTRIBUTION_DEFAULT;
}
