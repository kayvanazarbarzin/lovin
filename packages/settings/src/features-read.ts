// Reads a feature flag (kept apart from features.ts: values.ts imports the catalog, which will
// import the flag definitions).
import type { FeatureKey } from './features.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** True only when the tenant's active value is `true`; no value or any other value is off. */
export async function isFeatureEnabled(
  db: Database,
  tenantId: string,
  key: FeatureKey,
): Promise<boolean> {
  const values = await activeValues(db, tenantId, 'prod', [key]);
  return values.get(key)?.value === true;
}
