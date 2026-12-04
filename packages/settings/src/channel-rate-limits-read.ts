// Reads the tenant's send limit (kept apart from the schema: values.ts imports the catalog, which
// imports the schema).
import {
  CHANNEL_RATE_LIMITS_KEY,
  channelRateLimitsSchema,
  DEFAULT_RATE_LIMITS,
  type RateLimit,
  type RateLimitedProvider,
} from './channel-rate-limits.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** The tenant's limit for `provider`: the active setting's entry, else the default. */
export async function readChannelRateLimit(
  db: Database,
  tenantId: string,
  provider: RateLimitedProvider,
): Promise<RateLimit> {
  const values = await activeValues(db, tenantId, 'prod', [CHANNEL_RATE_LIMITS_KEY]);
  const parsed = channelRateLimitsSchema.safeParse(values.get(CHANNEL_RATE_LIMITS_KEY)?.value);
  return (parsed.success ? parsed.data[provider] : undefined) ?? DEFAULT_RATE_LIMITS[provider];
}
