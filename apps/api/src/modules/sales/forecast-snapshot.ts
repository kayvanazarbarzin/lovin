// The weekly forecast snapshot (T-504) the worker takes: for each live quota running now, in each
// tenant with `feature.sales.forecast` on, the figures of its owner in its period, counting the
// deals of the quota's responsible team only (so the trend never shows the team another team's
// deals). One row per owner and week (Saturday-based, tenant time zone): a later run of the same
// week rewrites it, so the row ends the week with the week's last figures.
import { isFeatureEnabled } from '@lavin/settings';
import type { Pool } from 'pg';
import { dealsByOwner, figuresOf, localDay, periodWindow } from './forecast.ts';
import { forecastDeals } from './forecast-deals.ts';
import type { OwnerType } from './quota-schema.ts';
import { FEATURE } from './quota-store.ts';

interface RunningQuota {
  id: string;
  team_id: string;
  owner_type: OwnerType;
  owner_id: string;
  period_kind: 'month' | 'quarter';
  period_year: number;
  period_number: number;
  target_amount: string;
  currency: string;
}

/** The Saturday that starts the local week of `now`, as YYYY-MM-DD. */
export function weekStart(now: Date, timeZone: string) {
  const day = new Date(`${localDay(now, timeZone)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 1) % 7));
  return day.toISOString().slice(0, 10);
}

async function snapshotQuota(
  pool: Pool,
  tenant: { id: string; timezone: string },
  quota: RunningQuota,
  now: Date,
) {
  const period = { kind: quota.period_kind, year: quota.period_year, number: quota.period_number };
  const window = periodWindow(period, tenant.timezone, now);
  const deals = await forecastDeals(pool, {
    tenantId: tenant.id,
    ownerType: quota.owner_type,
    filter: { text: 'd.team_id = $2', values: [quota.team_id] },
  });
  const figures = figuresOf(dealsByOwner(deals, window).get(quota.owner_id) ?? []);
  await pool.query(
    `INSERT INTO sale.forecast_snapshot AS s (tenant_id, owner_type, owner_id, week_start, quota_id,
            target_amount, currency, closed_won, weighted, commit_amount, best_case, pipeline)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     ON CONFLICT (tenant_id, owner_type, owner_id, week_start) DO UPDATE
       SET quota_id = excluded.quota_id, target_amount = excluded.target_amount,
           currency = excluded.currency, closed_won = excluded.closed_won,
           weighted = excluded.weighted, commit_amount = excluded.commit_amount,
           best_case = excluded.best_case, pipeline = excluded.pipeline, taken_at = now()`,
    [
      tenant.id,
      quota.owner_type,
      quota.owner_id,
      weekStart(now, tenant.timezone),
      quota.id,
      quota.target_amount,
      quota.currency,
      figures.closed_won,
      figures.weighted,
      figures.commit,
      figures.best_case,
      figures.pipeline,
    ],
  );
}

/** Snapshots every running quota; resolves the number of rows written. */
export async function takeForecastSnapshots(pool: Pool, now = new Date()) {
  const { rows: tenants } = await pool.query<{ id: string; timezone: string }>(
    'SELECT id, timezone FROM orgs.tenant ORDER BY id',
  );
  let written = 0;
  for (const tenant of tenants) {
    if (!(await isFeatureEnabled(pool, tenant.id, FEATURE))) continue;
    const { rows: quotas } = await pool.query<RunningQuota>(
      `SELECT id, team_id, owner_type, owner_id, period_kind, period_year, period_number,
              target_amount::text AS target_amount, currency
         FROM sale.quota
        WHERE tenant_id = $1 AND deleted_at IS NULL AND starts_at <= $2 AND ends_at > $2
        ORDER BY id`,
      [tenant.id, now],
    );
    for (const quota of quotas) await snapshotQuota(pool, tenant, quota, now);
    written += quotas.length;
  }
  return written;
}
