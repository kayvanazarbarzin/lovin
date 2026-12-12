// Reads the tenant's production sampling policy (kept apart from the schema: values.ts imports the
// catalog, which imports the schema).
import {
  PRODUCTION_SAMPLING_DEFAULT,
  PRODUCTION_SAMPLING_KEY,
  productionSamplingSchema,
} from './eval-production.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** The active `eval.production_sampling` value, else the default (no rules, no suite). */
export async function readProductionSampling(db: Database, tenantId: string) {
  const values = await activeValues(db, tenantId, 'prod', [PRODUCTION_SAMPLING_KEY]);
  const parsed = productionSamplingSchema.safeParse(values.get(PRODUCTION_SAMPLING_KEY)?.value);
  return parsed.success ? parsed.data : PRODUCTION_SAMPLING_DEFAULT;
}
