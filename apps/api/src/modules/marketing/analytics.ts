// Refresh of the marketing analytics views (T-328, migration 0057: `mktg.campaign_touch`). The
// database function refreshes CONCURRENTLY, so reports keep reading the previous rows meanwhile.
import type { Queryable } from '@lavin/events';

export async function refreshMarketingAnalytics(db: Queryable) {
  await db.query('SELECT mktg.refresh_analytics()');
}
