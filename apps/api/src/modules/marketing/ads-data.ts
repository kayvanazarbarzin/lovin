// Reads behind the ad report (T-505, MKT-008): per campaign and channel the leads credited to the
// campaign (first- or last-touch, as the ROI report), the daily ad figures and the cost entries.
// A channel is a UTM source: a lead's is the UTM source of its crediting touch, an ad account's
// spend is reported under the account's `utm_source`, a cost entry on a touchpoint under the
// touchpoint's UTM source (else its channel), any other cost entry under '' (unassigned).
import type { Pool } from 'pg';
import type { Label } from './ad-platforms.ts';
import { ATTRIBUTION } from './roi-data.ts';
import type { Model } from './roi.ts';

export interface ChannelLeads {
  campaign_id: string;
  channel: string;
  leads: number;
}

/** Live leads credited to a campaign under `model`, by campaign and channel. */
export async function channelLeads(pool: Pool, input: { tenantId: string; model: Model }) {
  const campaign = input.model === 'first_touch' ? 'a.first_touch' : 'a.last_touch';
  const { rows } = await pool.query<ChannelLeads>(
    `WITH ${ATTRIBUTION}
     SELECT ${campaign} AS campaign_id, coalesce(${campaign}_source, '') AS channel,
            count(*)::int AS leads
       FROM sale.crm_record l JOIN attribution a ON a.lead_record_id = l.record_id
      WHERE l.tenant_id = $1 AND l.entity = 'lead' AND NOT l.deleted
      GROUP BY 1, 2`,
    [input.tenantId],
  );
  return rows;
}

export interface SpendGroup {
  campaign_id: string;
  channel: string;
  label: Label;
  source: string;
  spend: string;
  /** Null for cost entries (they have no impressions or clicks). */
  impressions: string | null;
  clicks: string | null;
  rows: number;
}

/** Daily ad figures and cost entries of the campaigns, summed per channel, label and source. */
export async function spendGroups(pool: Pool, input: { tenantId: string; campaignIds: string[] }) {
  const { rows } = await pool.query<SpendGroup>(
    `SELECT s.campaign_id, a.utm_source AS channel, m.label, m.source,
            sum(m.spend)::text AS spend, sum(m.impressions)::text AS impressions,
            sum(m.clicks)::text AS clicks, count(*)::int AS rows
       FROM mktg.ad_metric m
       JOIN mktg.ad_set s ON s.id = m.ad_set_id
       JOIN mktg.ad_account a ON a.id = s.ad_account_id
      WHERE m.tenant_id = $1 AND s.campaign_id = ANY ($2::uuid[])
      GROUP BY 1, 2, 3, 4
     UNION ALL
     SELECT e.campaign_id,
            coalesce(nullif(t.utm ->> 'source', ''), t.channel, '') AS channel,
            CASE e.method WHEN 'csv' THEN 'import' ELSE 'manual' END AS label, e.source,
            sum(e.amount)::text, NULL, NULL, count(*)::int
       FROM mktg.cost_entry e LEFT JOIN mktg.touchpoint t ON t.id = e.touchpoint_id
      WHERE e.tenant_id = $1 AND e.campaign_id = ANY ($2::uuid[])
      GROUP BY 1, 2, 3, 4
      ORDER BY 1, 2, 3, 4`,
    [input.tenantId, input.campaignIds],
  );
  return rows;
}
