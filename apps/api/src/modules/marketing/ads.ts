// Ad accounts and ad sets (T-505, MKT-008). An ad account belongs to a business unit; adding one
// needs `marketing.campaign.edit` in that unit. An ad set links an account's ad set id to one
// campaign (and optionally one of its touchpoints): adding one needs edit on the campaign and on
// the account, and the account's currency must be the campaign's, so spend adds up. Listing
// follows `marketing.analytics.view`: accounts by unit, ad sets by their campaign's scope.
import { scopeFilter, type Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import type { Platform } from './ad-platforms.ts';
import { campaignScope, findCampaign } from './campaigns.ts';
import { EDIT, rowAllowed, type Actor } from './records.ts';

export const ANALYTICS = 'marketing.analytics.view';
export const FEATURE = 'feature.marketing.ads' as const;

export interface AdAccountRow {
  id: string;
  business_unit_id: string;
  platform: Platform;
  external_id: string;
  name: string;
  currency: string;
  utm_source: string;
  created_by: string;
  created_at: Date;
}

export interface AdSetRow {
  id: string;
  ad_account_id: string;
  campaign_id: string;
  touchpoint_id: string | null;
  external_id: string;
  name: string;
  created_at: Date;
}

const ACCOUNT_COLUMNS = `a.id, a.business_unit_id, a.platform, a.external_id, a.name, a.currency,
  a.utm_source, a.created_by, a.created_at`;
const SET_COLUMNS = `s.id, s.ad_account_id, s.campaign_id, s.touchpoint_id, s.external_id, s.name,
  s.created_at`;

const accountScope = (access: Access, permission: string, firstParameter: number) =>
  scopeFilter(access, permission, {
    columns: { tenant: 'a.tenant_id', businessUnit: 'a.business_unit_id', owner: 'a.created_by' },
    firstParameter,
  });

export async function listAdAccounts(db: Queryable, access: Access) {
  const accounts = accountScope(access, ANALYTICS, 1);
  const { rows } = await db.query<AdAccountRow>(
    `SELECT ${ACCOUNT_COLUMNS} FROM mktg.ad_account a WHERE ${accounts.text}
      ORDER BY a.platform, a.name, a.id`,
    accounts.values,
  );
  const campaigns = campaignScope(access, ANALYTICS, 2);
  const { rows: sets } = await db.query<AdSetRow>(
    `SELECT ${SET_COLUMNS} FROM mktg.ad_set s JOIN mktg.campaign c ON c.id = s.campaign_id
      WHERE s.ad_account_id = ANY ($1::uuid[]) AND ${campaigns.text}
      ORDER BY s.name, s.id`,
    [rows.map((row) => row.id), ...campaigns.values],
  );
  return rows.map((account) => ({
    ...account,
    ad_sets: sets.filter((set) => set.ad_account_id === account.id),
  }));
}

/** The account if the caller may edit it (add ad sets, import figures). */
export async function editableAccount(db: Queryable, access: Access, id: string) {
  const scope = accountScope(access, EDIT, 2);
  const { rows } = await db.query<AdAccountRow>(
    `SELECT ${ACCOUNT_COLUMNS} FROM mktg.ad_account a WHERE a.id = $1 AND ${scope.text}`,
    [id, ...scope.values],
  );
  return rows[0];
}

export interface AdAccountInput {
  businessUnitId: string;
  platform: Platform;
  externalId: string;
  name: string;
  currency: string;
  utmSource: string;
}

/** The new account; `denied` outside the caller's edit scope, `exists` for a known platform id. */
export async function createAdAccount(tx: ClientBase, actor: Actor, input: AdAccountInput) {
  const unit = { businessUnitId: input.businessUnitId, teamId: null, ownerId: actor.actorId };
  const { rowCount } = await tx.query(
    'SELECT 1 FROM orgs.business_unit WHERE id = $1 AND tenant_id = $2',
    [input.businessUnitId, actor.access.tenantId],
  );
  if (!rowCount || !(await rowAllowed(tx, actor.access, { permission: EDIT, ...unit })))
    return 'denied' as const;
  const { rows } = await tx.query<AdAccountRow>(
    `INSERT INTO mktg.ad_account AS a (tenant_id, business_unit_id, platform, external_id, name,
       currency, utm_source, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (tenant_id, platform, external_id) DO NOTHING RETURNING ${ACCOUNT_COLUMNS}`,
    [
      actor.access.tenantId,
      input.businessUnitId,
      input.platform,
      input.externalId,
      input.name,
      input.currency,
      input.utmSource,
      actor.actorId,
    ],
  );
  const row = rows[0];
  if (!row) return 'exists' as const;
  await audit(tx, actor, { action: 'marketing.ad_account.create', id: row.id, changes: input });
  return row;
}

export interface AdSetInput {
  adAccountId: string;
  campaignId: string;
  touchpointId: string | null;
  externalId: string;
  name: string;
}

export type AdSetRefusal =
  'unknown_account' | 'unknown_campaign' | 'unknown_touchpoint' | 'currency_mismatch' | 'exists';

async function touchpointFits(db: Queryable, input: AdSetInput) {
  if (!input.touchpointId) return true;
  const { rowCount } = await db.query(
    'SELECT 1 FROM mktg.touchpoint WHERE id = $1 AND campaign_id = $2',
    [input.touchpointId, input.campaignId],
  );
  return rowCount === 1;
}

export async function createAdSet(
  tx: ClientBase,
  actor: Actor,
  input: AdSetInput,
): Promise<AdSetRow | AdSetRefusal> {
  const account = await editableAccount(tx, actor.access, input.adAccountId);
  if (!account) return 'unknown_account';
  const campaign = await findCampaign(tx, actor.access, { id: input.campaignId, permission: EDIT });
  if (!campaign) return 'unknown_campaign';
  if (campaign.currency !== account.currency) return 'currency_mismatch';
  if (!(await touchpointFits(tx, input))) return 'unknown_touchpoint';
  const { rows } = await tx.query<AdSetRow>(
    `INSERT INTO mktg.ad_set AS s (tenant_id, business_unit_id, ad_account_id, campaign_id,
       touchpoint_id, external_id, name, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (ad_account_id, external_id) DO NOTHING RETURNING ${SET_COLUMNS}`,
    [
      actor.access.tenantId,
      campaign.business_unit_id,
      account.id,
      campaign.id,
      input.touchpointId,
      input.externalId,
      input.name,
      actor.actorId,
    ],
  );
  const row = rows[0];
  if (!row) return 'exists';
  await audit(tx, actor, { action: 'marketing.ad_set.create', id: row.id, changes: input });
  return row;
}

/** An ad set whose campaign the caller may edit (figures are typed in per ad set). */
export async function editableAdSet(db: Queryable, access: Access, id: string) {
  const scope = campaignScope(access, EDIT, 2);
  const { rows } = await db.query<AdSetRow>(
    `SELECT ${SET_COLUMNS} FROM mktg.ad_set s JOIN mktg.campaign c ON c.id = s.campaign_id
      WHERE s.id = $1 AND ${scope.text}`,
    [id, ...scope.values],
  );
  return rows[0];
}

export function audit(
  tx: ClientBase,
  actor: Actor,
  entry: { action: string; id: string; changes: object },
) {
  return writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: entry.action,
    entity_type: entry.action.split('.').slice(0, 2).join('.'),
    entity_id: entry.id,
    changes: { ...entry.changes },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
}
