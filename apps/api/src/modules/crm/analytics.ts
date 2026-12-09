// Refresh of the sales analytics views (T-328, migration 0057: `sale.lead_daily`). The database
// function refreshes CONCURRENTLY, so reports keep reading the previous rows meanwhile.
import type { Queryable } from '@lavin/events';

export async function refreshSalesAnalytics(db: Queryable) {
  await db.query('SELECT sale.refresh_analytics()');
}
