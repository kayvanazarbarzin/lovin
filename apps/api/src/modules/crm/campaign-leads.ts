// Leads of a campaign for marketing reports (T-327), counted on the CRM projection: live leads
// whose `campaign_id` is the campaign and, for each UTM part given, whose `utm_<part>` equals it
// (both normalized at intake), and of those the converted ones. Counts only — no lead fields leave.
import type { Queryable } from '@lavin/events';

const UTM_PARTS = ['source', 'medium', 'campaign', 'term', 'content'] as const;

export interface CampaignLeadCounts {
  leads: number;
  converted: number;
}

export async function campaignLeadCounts(
  db: Queryable,
  input: { tenantId: string; campaignId: string; utm: Record<string, string> },
): Promise<CampaignLeadCounts> {
  const values: unknown[] = [input.tenantId, input.campaignId];
  const utm = UTM_PARTS.filter((part) => input.utm[part]).map((part) => {
    values.push(`utm_${part}`, input.utm[part]);
    return `AND fields ->> $${values.length - 1} = $${values.length}`;
  });
  const { rows } = await db.query<{ leads: string; converted: string }>(
    `SELECT count(*) AS leads, count(*) FILTER (WHERE fields ->> 'status' = 'converted') AS converted
       FROM sale.crm_record
      WHERE tenant_id = $1 AND entity = 'lead' AND NOT deleted
        AND fields ->> 'campaign_id' = $2 ${utm.join(' ')}`,
    values,
  );
  return { leads: Number(rows[0]?.leads ?? 0), converted: Number(rows[0]?.converted ?? 0) };
}
