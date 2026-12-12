// Reads the tenant's quality drift check (kept apart from the schema: values.ts imports the catalog,
// which imports the schema).
import { QUALITY_DRIFT_DEFAULT, QUALITY_DRIFT_KEY, qualityDriftSchema } from './eval-drift.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** The active `eval.quality_drift` value, else the default. */
export async function readQualityDrift(db: Database, tenantId: string) {
  const values = await activeValues(db, tenantId, 'prod', [QUALITY_DRIFT_KEY]);
  const parsed = qualityDriftSchema.safeParse(values.get(QUALITY_DRIFT_KEY)?.value);
  return parsed.success ? parsed.data : QUALITY_DRIFT_DEFAULT;
}
