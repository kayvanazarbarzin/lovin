// Dashboard drilldowns (T-330): the records behind a figure, read live and within the caller's
// dashboard scope. Leads use the same day, channel and campaign rules as `sale.lead_daily`; their
// personal data (name, phone, e-mail, company) is included only where the caller holds
// `crm.lead.export` over that lead, then the tenant's field policies apply. Deals show the amount
// only in the financial scope with a visible amount, and the loss reason when the policy allows.
import { applyFieldPolicy, scopeFilter, type Access } from '@lavin/authz';
import { recordAggregateId } from '@lavin/crm-adapter';
import type { Pool } from 'pg';
import { dealFieldsVisible } from '../crm/index.ts';
import { dealRows, outcomesOf, type Outcome } from './deal-sections.ts';
import type { Filters } from './filters.ts';
import { DASHBOARD, LEAD_PII } from './options.ts';

export const DRILLDOWN_LIMIT = 200;
const PII_FIELDS = ['full_name', 'phone', 'email', 'company_name'] as const;
const CHANNEL = `coalesce(nullif(lower(btrim(r.fields ->> 'utm_source')), ''),
  nullif(r.fields ->> 'source', ''), 'unknown')`;
const STATUS = `coalesce(nullif(r.fields ->> 'status', ''), 'new')`;
const CREATED = 'coalesce(r.created_at, r.changed_at)';

export interface LeadRow {
  record_id: string;
  status: string;
  source: string | null;
  channel: string;
  campaign_id: string | null;
  team_id: string | null;
  owner_user_id: string | null;
  created_at: Date;
  fields: Record<string, unknown>;
  pii: boolean;
}

/** A drilldown lead; the field policy may mask or drop the personal fields. */
export interface LeadItem {
  id: string;
  status: string;
  source: string | null;
  channel: string;
  campaign_id: string | null;
  team_id: string | null;
  owner_id: string | null;
  created_at: string;
  full_name?: string;
  phone?: string;
  email?: string;
  company_name?: string;
}

export interface LeadFilter extends Filters {
  status: string | null;
  ownerId: string | null;
}

function leadScopes(access: Access, firstParameter = 11) {
  const columns = {
    tenant: 'r.tenant_id',
    businessUnit: 't.business_unit_id',
    team: 'r.team_id',
    owner: 'r.owner_user_id',
  };
  const scope = scopeFilter(access, DASHBOARD, { columns, firstParameter });
  const pii = scopeFilter(access, LEAD_PII, {
    columns,
    firstParameter: firstParameter + scope.values.length,
  });
  return { scope, pii };
}

/** Leads of the filter, newest first, at most `limit` (one more than shown tells `truncated`). */
export async function leadRows(
  pool: Pool,
  access: Access,
  input: { filter: LeadFilter; limit: number },
) {
  const { filter, limit } = input;
  const { scope, pii } = leadScopes(access);
  const { rows } = await pool.query<LeadRow>(
    `SELECT r.record_id, ${STATUS} AS status, r.fields ->> 'source' AS source, ${CHANNEL} AS channel,
            lower(r.fields ->> 'campaign_id') AS campaign_id, r.team_id, r.owner_user_id,
            ${CREATED} AS created_at, r.fields, (${pii.text}) AS pii
       FROM sale.crm_record r LEFT JOIN orgs.team t ON t.id = r.team_id
      WHERE r.tenant_id = $1 AND r.entity = 'lead' AND NOT r.deleted
        AND (${CREATED} AT TIME ZONE $4)::date >= ($2::timestamptz AT TIME ZONE $4)::date
        AND (${CREATED} AT TIME ZONE $4)::date
            <= (($3::timestamptz - interval '1 millisecond') AT TIME ZONE $4)::date
        AND ($5::text IS NULL OR ${CHANNEL} = $5)
        AND ($6::text IS NULL OR lower(r.fields ->> 'campaign_id') = $6)
        AND ($7::uuid IS NULL OR r.team_id = $7)
        AND ($8::text IS NULL OR ${STATUS} = $8)
        AND ($9::uuid IS NULL OR r.owner_user_id = $9)
        AND ${scope.text}
      ORDER BY ${CREATED} DESC, r.record_id LIMIT $10`,
    [
      access.tenantId,
      filter.from,
      filter.to,
      filter.timeZone,
      filter.channel,
      filter.campaignId,
      filter.teamId,
      filter.status,
      filter.ownerId,
      limit,
      ...scope.values,
      ...pii.values,
    ],
  );
  return rows;
}

/** The given live leads inside the dashboard scope (cohort drilldown, T-507), newest first. */
export async function leadRowsOf(pool: Pool, access: Access, recordIds: string[]) {
  const { scope, pii } = leadScopes(access, 3);
  const { rows } = await pool.query<LeadRow>(
    `SELECT r.record_id, ${STATUS} AS status, r.fields ->> 'source' AS source, ${CHANNEL} AS channel,
            lower(r.fields ->> 'campaign_id') AS campaign_id, r.team_id, r.owner_user_id,
            ${CREATED} AS created_at, r.fields, (${pii.text}) AS pii
       FROM sale.crm_record r LEFT JOIN orgs.team t ON t.id = r.team_id
      WHERE r.tenant_id = $1 AND r.entity = 'lead' AND NOT r.deleted
        AND r.record_id = ANY ($2::text[]) AND ${scope.text}
      ORDER BY ${CREATED} DESC, r.record_id`,
    [access.tenantId, recordIds, ...scope.values, ...pii.values],
  );
  return rows;
}

export function leadItem(access: Access, row: LeadRow): LeadItem {
  const item: LeadItem & Record<string, unknown> = {
    id: recordAggregateId(access.tenantId, 'lead', row.record_id),
    status: row.status,
    source: row.source,
    channel: row.channel,
    campaign_id: row.campaign_id,
    team_id: row.team_id,
    owner_id: row.owner_user_id,
    created_at: row.created_at.toISOString(),
  };
  if (!row.pii) return item;
  for (const field of PII_FIELDS) {
    const value = row.fields[field];
    if (typeof value === 'string' && value) item[field] = value;
  }
  return applyFieldPolicy(access, 'crm.contact', item) as unknown as LeadItem;
}

export async function leadDrilldown(pool: Pool, access: Access, filter: LeadFilter) {
  const rows = await leadRows(pool, access, { filter, limit: DRILLDOWN_LIMIT + 1 });
  return {
    items: rows.slice(0, DRILLDOWN_LIMIT).map((row) => leadItem(access, row)),
    truncated: rows.length > DRILLDOWN_LIMIT,
  };
}

export interface DealFilter extends Filters {
  outcome: Outcome | null;
  ownerId: string | null;
}

/** Every deal of the filter with its outcome, newest first. */
export async function dealItems(pool: Pool, access: Access, filter: DealFilter) {
  const rows = await dealRows(pool, access, filter);
  const outcomes = await outcomesOf(pool, access.tenantId, rows);
  const visible = dealFieldsVisible(access);
  const matched = rows
    .map((row, index) => ({ row, outcome: outcomes[index] ?? 'open' }))
    .filter(({ outcome }) => !filter.outcome || outcome === filter.outcome)
    .filter(({ row }) => !filter.ownerId || row.owner_user_id === filter.ownerId);
  return matched.map(({ row, outcome }) => ({
    id: recordAggregateId(access.tenantId, 'deal', row.record_id),
    title: row.title,
    pipeline_key: row.pipeline_key,
    stage_id: row.stage,
    outcome,
    team_id: row.team_id,
    owner_id: row.owner_user_id,
    created_at: row.created_at.toISOString(),
    ...(row.financial && visible.amount
      ? { amount: row.amount === null ? null : Number(row.amount) }
      : {}),
    ...(visible.lostReason && row.lost_reason ? { lost_reason: row.lost_reason } : {}),
  }));
}

export async function dealDrilldown(pool: Pool, access: Access, filter: DealFilter) {
  const items = await dealItems(pool, access, filter);
  return { items: items.slice(0, DRILLDOWN_LIMIT), truncated: items.length > DRILLDOWN_LIMIT };
}
