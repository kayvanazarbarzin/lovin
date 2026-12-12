// Reads behind the campaign ROI report (T-329, PRD AT-15), computed live from the base tables so
// attribution and the unknown bucket agree exactly. A person's touches are the lead records naming
// an existing campaign; a lead merged into another touches for the lead it was merged into (as the
// `mktg.campaign_touch` view, T-328). First-touch = the campaign of the earliest touch, last-touch
// = of the latest (ties by record id); each also names the UTM source of that touch (T-505 channel
// figures). Reads other schemas read-only (ADR-008 §3).
import { scopeFilter, type Access } from '@lavin/authz';
import type { Pool } from 'pg';
import { campaignScope } from './campaigns.ts';
import { FINANCIAL } from './costs.ts';

const ANALYTICS = 'marketing.analytics.view';

/** Kept lead of a (possibly merged) lead record id held in `${column}`. */
export const kept = (column: string) => `LEFT JOIN LATERAL (
    SELECT lm.kept_record_id FROM sale.lead_merge lm
     WHERE lm.tenant_id = $1 AND lm.status = 'merged' AND ${column} = ANY (lm.merged_record_ids)
     ORDER BY lm.created_at DESC LIMIT 1) m ON true`;

export const ATTRIBUTION = `touch AS (
    SELECT coalesce(m.kept_record_id, r.record_id) AS lead_record_id, c.id AS campaign_id,
           coalesce(r.created_at, r.changed_at) AS touched_at, r.record_id,
           lower(btrim(coalesce(r.fields ->> 'utm_source', ''))) AS source
      FROM sale.crm_record r
      JOIN mktg.campaign c
        ON c.tenant_id = r.tenant_id AND c.id::text = lower(r.fields ->> 'campaign_id')
      ${kept('r.record_id')}
     WHERE r.tenant_id = $1 AND r.entity = 'lead'
       AND (NOT r.deleted OR m.kept_record_id IS NOT NULL)),
  attribution AS (
    SELECT lead_record_id,
           (array_agg(campaign_id ORDER BY touched_at, record_id))[1] AS first_touch,
           (array_agg(campaign_id ORDER BY touched_at DESC, record_id DESC))[1] AS last_touch,
           (array_agg(source ORDER BY touched_at, record_id))[1] AS first_touch_source,
           (array_agg(source ORDER BY touched_at DESC, record_id DESC))[1] AS last_touch_source
      FROM touch GROUP BY lead_record_id)`;

export interface Touches {
  first_touch: string | null;
  last_touch: string | null;
  /** UTM source of the first / last touch ('' = none). */
  first_touch_source?: string | null;
  last_touch_source?: string | null;
}

export interface LeadGroup extends Touches {
  /** Inside the caller's lead scope (only matters for leads without a campaign). */
  in_scope: boolean;
  leads: number;
  converted: number;
}

/** Live leads counted by their first and last campaign. */
export async function leadGroups(pool: Pool, access: Access) {
  const scope = scopeFilter(access, ANALYTICS, {
    columns: {
      tenant: 'l.tenant_id',
      businessUnit: 't.business_unit_id',
      team: 'l.team_id',
      owner: 'l.owner_user_id',
    },
    firstParameter: 2,
  });
  const { rows } = await pool.query<LeadGroup>(
    `WITH ${ATTRIBUTION}
     SELECT a.first_touch, a.last_touch, (${scope.text}) AS in_scope, count(*)::int AS leads,
            count(*) FILTER (WHERE l.fields ->> 'status' = 'converted')::int AS converted
       FROM sale.crm_record l
       LEFT JOIN orgs.team t ON t.id = l.team_id
       LEFT JOIN attribution a ON a.lead_record_id = l.record_id
      WHERE l.tenant_id = $1 AND l.entity = 'lead' AND NOT l.deleted
      GROUP BY 1, 2, 3`,
    [access.tenantId, ...scope.values],
  );
  return rows;
}

/** The touches of each given lead record (through merges), in the same order. */
export async function touchesOf(pool: Pool, tenantId: string, leadRecordIds: string[]) {
  const { rows } = await pool.query<Touches>(
    `WITH ${ATTRIBUTION},
     linked AS (
       SELECT i.n, coalesce(m.kept_record_id, i.lead_record_id) AS lead_record_id
         FROM unnest($2::text[]) WITH ORDINALITY AS i(lead_record_id, n)
         ${kept('i.lead_record_id')})
     SELECT a.first_touch, a.last_touch, a.first_touch_source, a.last_touch_source
       FROM linked LEFT JOIN attribution a ON a.lead_record_id = linked.lead_record_id
      ORDER BY linked.n`,
    [tenantId, leadRecordIds],
  );
  return rows;
}

export interface CampaignItem {
  id: string;
  name: string;
  status: string;
  currency: string;
  /** Inside the caller's `analytics.financial.view` scope. */
  financial: boolean;
}

/** Campaigns the caller may analyse (newest first), optionally one. */
export async function campaignsOf(pool: Pool, access: Access, campaignId: string | null) {
  const view = campaignScope(access, ANALYTICS, 2);
  const financial = campaignScope(access, FINANCIAL, 2 + view.values.length);
  const { rows } = await pool.query<CampaignItem>(
    `SELECT c.id, c.name, c.status, c.currency, (${financial.text}) AS financial
       FROM mktg.campaign c
      WHERE ($1::uuid IS NULL OR c.id = $1) AND ${view.text}
      ORDER BY c.starts_at DESC, c.id`,
    [campaignId, ...view.values, ...financial.values],
  );
  return rows;
}

export interface CostGroup {
  campaign_id: string;
  source: string;
  amount: string;
  entries: number;
  last_recorded_at: Date;
}

/** Cost entries of the campaigns summed per source. */
export async function costGroups(pool: Pool, tenantId: string, campaignIds: string[]) {
  const { rows } = await pool.query<CostGroup>(
    `SELECT campaign_id, source, sum(amount)::text AS amount, count(*)::int AS entries,
            max(created_at) AS last_recorded_at
       FROM mktg.cost_entry WHERE tenant_id = $1 AND campaign_id = ANY ($2::uuid[])
      GROUP BY campaign_id, source ORDER BY campaign_id, source`,
    [tenantId, campaignIds],
  );
  return rows;
}
