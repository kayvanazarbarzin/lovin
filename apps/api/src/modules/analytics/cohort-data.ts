// Reads behind the lead cohorts (T-507): live leads created in the period inside the caller's
// dashboard scope (optionally of one team); each lead's won deals — linked by `lead_id` or by
// contact match as in the ROI report, through merges to the kept lead — with their win instant;
// and, for a territory filter, the leads linked to a deal whose account is in the territory.
import { scopeFilter, type Access } from '@lavin/authz';
import { recordIdOf } from '@lavin/crm-adapter';
import type { Pool } from 'pg';
import { wonAtOf, wonDeals } from '../crm/index.ts';
import type { CohortLead, LeadWin } from './cohort.ts';
import { DASHBOARD, FINANCIAL } from './options.ts';

export interface CohortFilter {
  from: Date;
  to: Date;
  teamId: string | null;
  territoryId: string | null;
}

export async function cohortLeads(pool: Pool, access: Access, filter: CohortFilter) {
  const scope = scopeFilter(access, DASHBOARD, {
    columns: {
      tenant: 'r.tenant_id',
      businessUnit: 't.business_unit_id',
      team: 'r.team_id',
      owner: 'r.owner_user_id',
    },
    firstParameter: 5,
  });
  const { rows } = await pool.query<{ record_id: string; created_at: Date }>(
    `SELECT r.record_id, coalesce(r.created_at, r.changed_at) AS created_at
       FROM sale.crm_record r LEFT JOIN orgs.team t ON t.id = r.team_id
      WHERE r.tenant_id = $1 AND r.entity = 'lead' AND NOT r.deleted
        AND coalesce(r.created_at, r.changed_at) >= $2 AND coalesce(r.created_at, r.changed_at) < $3
        AND ($4::uuid IS NULL OR r.team_id = $4) AND ${scope.text}`,
    [access.tenantId, filter.from, filter.to, filter.teamId, ...scope.values],
  );
  return rows.map((row): CohortLead => ({ recordId: row.record_id, createdAt: row.created_at }));
}

/** Lead record id → the lead it was last merged into (ids never merged map to themselves). */
async function keptLeads(pool: Pool, tenantId: string, ids: string[]) {
  const { rows } = await pool.query<{ id: string; kept: string }>(
    `SELECT i.id, coalesce((SELECT lm.kept_record_id FROM sale.lead_merge lm
                             WHERE lm.tenant_id = $1 AND lm.status = 'merged'
                               AND i.id = ANY (lm.merged_record_ids)
                             ORDER BY lm.created_at DESC LIMIT 1), i.id) AS kept
       FROM unnest($2::text[]) AS i(id)`,
    [tenantId, ids],
  );
  return new Map(rows.map((row) => [row.id, row.kept]));
}

/** Won deals by kept lead record id; also each won deal's kept lead (for the territory filter). */
export async function leadWins(pool: Pool, access: Access) {
  const won = (await wonDeals(pool, access, FINANCIAL)).filter((deal) => deal.leadRecordId);
  const wonAt = await wonAtOf(
    pool,
    access.tenantId,
    won.map((deal) => deal.recordId),
  );
  const kept = await keptLeads(
    pool,
    access.tenantId,
    won.map((deal) => deal.leadRecordId as string),
  );
  const wins = new Map<string, LeadWin[]>();
  const dealLeads = new Map<string, string>();
  for (const deal of won) {
    const at = wonAt.get(deal.recordId);
    const lead = kept.get(deal.leadRecordId as string);
    if (!at || !lead) continue;
    dealLeads.set(deal.recordId, lead);
    const entry = { wonAt: at, amount: deal.amount, financial: deal.inScope };
    wins.set(lead, [...(wins.get(lead) ?? []), entry]);
  }
  return { wins, dealLeads };
}

/** Kept leads linked (lead id, or a won deal's contact match) to a deal in the territory. */
export async function territoryLeads(
  pool: Pool,
  access: Access,
  input: { territoryId: string; dealLeads: Map<string, string> },
) {
  const { rows } = await pool.query<{ record_id: string; lead_id: string | null }>(
    `SELECT r.record_id, r.fields ->> 'lead_id' AS lead_id
       FROM sale.crm_record r
      WHERE r.tenant_id = $1 AND r.entity = 'deal' AND NOT r.deleted
        AND EXISTS (
          SELECT 1 FROM sale.territory y
            JOIN sale.customer_group_member m ON m.group_id = ANY (y.group_ids)
            JOIN sale.customer_group g ON g.id = m.group_id AND g.deleted_at IS NULL
           WHERE y.id = $2 AND y.tenant_id = $1 AND y.deleted_at IS NULL AND m.tenant_id = $1
             AND m.member AND m.account_id::text = r.fields ->> 'account_id')`,
    [access.tenantId, input.territoryId],
  );
  const linked = rows.flatMap((row) => {
    const byField = row.lead_id ? recordIdOf(access.tenantId, 'lead', row.lead_id) : null;
    const byWin = input.dealLeads.get(row.record_id);
    return [byField, byWin].filter((id): id is string => Boolean(id));
  });
  const kept = await keptLeads(pool, access.tenantId, linked);
  return new Set(linked.map((id) => kept.get(id) ?? id));
}

export async function territoryNames(pool: Pool, tenantId: string) {
  const { rows } = await pool.query<{ id: string; name: string }>(
    `SELECT id, name FROM sale.territory WHERE tenant_id = $1 AND deleted_at IS NULL
      ORDER BY name, id LIMIT 200`,
    [tenantId],
  );
  return rows;
}
