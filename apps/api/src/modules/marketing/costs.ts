// Campaign cost entries (T-329, ADR-008 §2 `cost_entry`, PRD AT-15): money spent on a campaign or
// one of its touchpoints over a period, typed in or imported from CSV, always with its source.
// Adding needs `marketing.campaign.edit` on the campaign (any stage: costs arrive after the run);
// reading, `analytics.financial.view`. An entry is in the campaign's currency, so a campaign's
// costs add up. Entries are append-only; one audit row per manual entry or per imported file.
import { randomUUID } from 'node:crypto';
import type { Access } from '@lavin/authz';
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import { campaignScope, findCampaign, type CampaignRow } from './campaigns.ts';
import { EDIT, type Actor } from './records.ts';

export const FINANCIAL = 'analytics.financial.view';

export interface CostInput {
  campaignId: string;
  touchpointId: string | null;
  amount: string;
  currency: string | null;
  startsAt: Date;
  endsAt: Date;
  source: string;
  note: string;
}

export type CostRefusal = 'unknown_campaign' | 'unknown_touchpoint' | 'currency_mismatch';

export interface CostRow {
  id: string;
  campaign_id: string;
  touchpoint_id: string | null;
  amount: string;
  currency: string;
  period_starts_at: Date;
  period_ends_at: Date;
  source: string;
  method: 'manual' | 'csv';
  import_id: string | null;
  note: string;
  created_by: string;
  created_at: Date;
}

const COLUMNS = `e.id, e.campaign_id, e.touchpoint_id, e.amount::text AS amount, e.currency,
  e.period_starts_at, e.period_ends_at, e.source, e.method, e.import_id, e.note, e.created_by,
  e.created_at`;

/** Campaigns already looked up in one request (an import names a few campaigns many times). */
export type CampaignCache = Map<string, CampaignRow | undefined>;

async function editableCampaign(db: Queryable, access: Access, id: string, cache: CampaignCache) {
  if (!cache.has(id)) cache.set(id, await findCampaign(db, access, { id, permission: EDIT }));
  return cache.get(id);
}

/** The campaign the entry is for, or why it is refused. */
export async function checkCost(
  db: Queryable,
  access: Access,
  input: { cost: CostInput; cache: CampaignCache },
): Promise<{ refusal: CostRefusal } | { campaign: CampaignRow }> {
  const { cost } = input;
  const campaign = await editableCampaign(db, access, cost.campaignId, input.cache);
  if (!campaign) return { refusal: 'unknown_campaign' };
  if (cost.currency && cost.currency !== campaign.currency) return { refusal: 'currency_mismatch' };
  if (!cost.touchpointId) return { campaign };
  const { rowCount } = await db.query(
    'SELECT 1 FROM mktg.touchpoint WHERE id = $1 AND campaign_id = $2',
    [cost.touchpointId, campaign.id],
  );
  return rowCount ? { campaign } : { refusal: 'unknown_touchpoint' };
}

/** Inserts checked entries; `importId` marks the rows of one CSV file. */
export async function insertCosts(
  tx: ClientBase,
  actor: Actor,
  input: { entries: { cost: CostInput; campaign: CampaignRow }[]; importId: string | null },
) {
  const saved: CostRow[] = [];
  for (const { cost, campaign } of input.entries) {
    const { rows } = await tx.query<CostRow>(
      `INSERT INTO mktg.cost_entry AS e (tenant_id, business_unit_id, campaign_id, touchpoint_id,
         amount, currency, period_starts_at, period_ends_at, source, method, import_id, note,
         created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING ${COLUMNS}`,
      [
        actor.access.tenantId,
        campaign.business_unit_id,
        campaign.id,
        cost.touchpointId,
        cost.amount,
        campaign.currency,
        cost.startsAt,
        cost.endsAt,
        cost.source,
        input.importId ? 'csv' : 'manual',
        input.importId,
        cost.note,
        actor.actorId,
      ],
    );
    saved.push(rows[0] as CostRow);
  }
  return saved;
}

export function auditCosts(
  tx: ClientBase,
  actor: Actor,
  input: { rows: CostRow[]; importId?: string },
) {
  const first = input.rows[0];
  return writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.actorId,
    action: input.importId ? 'marketing.cost.import' : 'marketing.cost.create',
    entity_type: input.importId ? 'marketing.cost_import' : 'marketing.cost_entry',
    entity_id: input.importId ?? first?.id ?? '',
    changes: {
      entries: input.rows.length,
      campaigns: [...new Set(input.rows.map((row) => row.campaign_id))],
      ...(input.importId ? {} : { amount: first?.amount, source: first?.source }),
    },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
}

export const newImportId = () => randomUUID();

/** Entries of one campaign in the caller's financial scope; undefined = campaign not visible. */
export async function listCosts(db: Queryable, access: Access, campaignId: string) {
  const scope = campaignScope(access, FINANCIAL, 2);
  const { rows: visible } = await db.query(
    `SELECT 1 FROM mktg.campaign c WHERE c.id = $1 AND ${scope.text}`,
    [campaignId, ...scope.values],
  );
  if (!visible.length) return undefined;
  const { rows } = await db.query<CostRow>(
    `SELECT ${COLUMNS} FROM mktg.cost_entry e
      WHERE e.tenant_id = $1 AND e.campaign_id = $2
      ORDER BY e.period_starts_at, e.created_at, e.id`,
    [access.tenantId, campaignId],
  );
  return rows;
}
