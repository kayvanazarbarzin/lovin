// Record exports (T-331): every lead or deal of a drilldown (≤ EXPORT_MAX_ROWS), not only the
// first 200. Personal data the caller may not see — no `crm.lead.export` over the lead, or a field
// policy that hides it — is written as MASKED, so the columns are the same for everyone; a masking
// policy's partly hidden value is kept as the policy gives it. Amounts outside the financial scope
// are MASKED too.
import type { Access } from '@lavin/authz';
import type { Pool } from 'pg';
import { visibleCampaignNames } from '../marketing/index.ts';
import { displayNames } from './choices.ts';
import { dealItems, leadItem, leadRows, type LeadRow } from './drilldown.ts';
import { jalaliText } from './export-csv.ts';
import {
  channelText,
  EXPORT_MAX_ROWS,
  MASKED,
  statusText,
  type Sheet,
  type SheetContext,
} from './export-sheet.ts';

const PERSONAL = ['full_name', 'phone', 'email', 'company_name'] as const;

async function namesOf(pool: Pool, access: Access, ids: { people: string[]; teams: string[] }) {
  const people = await displayNames(pool, access.tenantId, [...new Set(ids.people)]);
  const { rows } = await pool.query<{ id: string; name: string }>(
    'SELECT id, name FROM orgs.team WHERE tenant_id = $1 AND id = ANY ($2::uuid[])',
    [access.tenantId, [...new Set(ids.teams)]],
  );
  const teams = new Map(rows.map((row) => [row.id, row.name]));
  return {
    person: (id: string | null) => (id ? (people.get(id) ?? id) : ''),
    team: (id: string | null) => (id ? (teams.get(id) ?? id) : ''),
  };
}

function personal(access: Access, row: LeadRow): string[] {
  const item = leadItem(access, row) as unknown as Record<string, unknown>;
  return PERSONAL.map((field) => {
    const shown = item[field];
    if (typeof shown === 'string' && shown) return shown;
    const stored = row.fields[field];
    return typeof stored === 'string' && stored ? MASKED : '';
  });
}

export async function leadSheet({ pool, access, filters, query, t }: SheetContext): Promise<Sheet> {
  const filter = { ...filters, status: query.status, ownerId: query.owner_id };
  const found = await leadRows(pool, access, { filter, limit: EXPORT_MAX_ROWS + 1 });
  const rows = found.slice(0, EXPORT_MAX_ROWS);
  const names = await namesOf(pool, access, {
    people: rows.flatMap((row) => (row.owner_user_id ? [row.owner_user_id] : [])),
    teams: rows.flatMap((row) => (row.team_id ? [row.team_id] : [])),
  });
  const campaigns = await visibleCampaignNames(pool, access, [
    ...new Set(rows.flatMap((row) => (row.campaign_id ? [row.campaign_id] : []))),
  ]);
  const header = [
    'analytics.col.createdAt',
    'analytics.col.status',
    'analytics.channel',
    'analytics.campaign',
    'analytics.team',
    'analytics.col.owner',
    'analytics.col.name',
    'analytics.col.phone',
    'analytics.col.email',
    'analytics.col.company',
  ] as const;
  return {
    header: header.map((key) => t(key)),
    rows: rows.map((row) => [
      jalaliText(row.created_at, filters.timeZone),
      statusText(t, row.status),
      channelText(t, row.channel),
      row.campaign_id ? (campaigns.get(row.campaign_id) ?? row.campaign_id) : '',
      names.team(row.team_id),
      names.person(row.owner_user_id),
      ...personal(access, row),
    ]),
    truncated: found.length > EXPORT_MAX_ROWS,
  };
}

export async function dealSheet({ pool, access, filters, query, t }: SheetContext): Promise<Sheet> {
  const filter = { ...filters, outcome: query.outcome, ownerId: query.owner_id };
  const found = await dealItems(pool, access, filter);
  const items = found.slice(0, EXPORT_MAX_ROWS);
  const names = await namesOf(pool, access, {
    people: items.flatMap((item) => (item.owner_id ? [item.owner_id] : [])),
    teams: items.flatMap((item) => (item.team_id ? [item.team_id] : [])),
  });
  const amount = (item: (typeof items)[number]) => {
    if (!('amount' in item)) return MASKED;
    return item.amount === null || item.amount === undefined ? '' : String(item.amount);
  };
  const header = [
    'analytics.col.createdAt',
    'analytics.col.title',
    'analytics.col.pipeline',
    'analytics.velocity.stage',
    'analytics.col.outcome',
    'analytics.col.amount',
    'analytics.reason',
    'analytics.team',
    'analytics.col.owner',
  ] as const;
  return {
    header: header.map((key) => t(key)),
    rows: items.map((item) => [
      jalaliText(new Date(item.created_at), filters.timeZone),
      item.title ?? '',
      item.pipeline_key,
      item.stage_id,
      t(`analytics.outcome.${item.outcome}`),
      amount(item),
      item.lost_reason ?? '',
      names.team(item.team_id),
      names.person(item.owner_id),
    ]),
    truncated: found.length > EXPORT_MAX_ROWS,
  };
}
