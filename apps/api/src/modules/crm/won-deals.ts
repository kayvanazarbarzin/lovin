// Won deals and the lead each came from, for the campaign ROI report (T-329, PRD AT-15). A deal
// names its lead by `lead_id` (given when it was created); a deal without one is matched through
// its contact: the earliest live lead with the contact's phone or e-mail (both normalized at
// intake). Which link was used goes back with the deal, so the report can show it as provenance.
// Won = the deal's stage has outcome `won` in the pipeline version the deal pinned, else in the
// published one (as on the funnel report).
import { scopeFilter, type Access } from '@lavin/authz';
import { recordIdOf } from '@lavin/crm-adapter';
import type { Pipeline } from '@lavin/settings';
import type { Pool } from 'pg';
import { pinnedPipelines } from './deal-board.ts';
import { pipelinesAt } from './deals.ts';

export type DealLeadLink = 'lead_id' | 'contact_match';

export interface WonDeal {
  amount: number;
  /** Corteza record id of the linked lead (it may have been merged into another since). */
  leadRecordId: string | null;
  link: DealLeadLink | null;
  /** Inside the caller's scope of the permission the caller asked about. */
  inScope: boolean;
}

interface Row {
  pipeline_key: string;
  pipeline_version: number;
  stage: string;
  amount: string | null;
  lead_id: string | null;
  contact_id: string | null;
  in_scope: boolean;
}

async function dealRows(pool: Pool, access: Access, permission: string) {
  const scope = scopeFilter(access, permission, {
    columns: {
      tenant: 'd.tenant_id',
      businessUnit: 't.business_unit_id',
      team: 'd.team_id',
      owner: 'd.owner_user_id',
    },
    firstParameter: 2,
  });
  const { rows } = await pool.query<Row>(
    `SELECT d.pipeline_key, d.pipeline_version, d.stage, d.amount::text AS amount,
            r.fields ->> 'lead_id' AS lead_id, r.fields ->> 'contact_id' AS contact_id,
            (${scope.text}) AS in_scope
       FROM sale.deal d
       JOIN sale.crm_record r
         ON r.tenant_id = d.tenant_id AND r.entity = 'deal' AND r.record_id = d.record_id
       LEFT JOIN orgs.team t ON t.id = d.team_id
      WHERE d.tenant_id = $1`,
    [access.tenantId, ...scope.values],
  );
  return rows;
}

/** `won(row)`: the stage's outcome in the pinned version, else in the published pipeline. */
async function wonCheck(pool: Pool, tenantId: string, rows: Row[]) {
  const published = new Map(
    ((await pipelinesAt(pool, tenantId))?.pipelines ?? []).map((item) => [item.key, item]),
  );
  const pinned = new Map<string, Map<number, Pipeline>>();
  for (const key of new Set(rows.map((row) => row.pipeline_key))) {
    const versions = rows
      .filter((row) => row.pipeline_key === key)
      .map((row) => row.pipeline_version);
    pinned.set(key, await pinnedPipelines(pool, tenantId, key, versions));
  }
  const stageIn = (row: Row, pipeline?: Pipeline) =>
    pipeline?.stages.find((stage) => stage.id === row.stage);
  return (row: Row) =>
    (
      stageIn(row, pinned.get(row.pipeline_key)?.get(row.pipeline_version)) ??
      stageIn(row, published.get(row.pipeline_key))
    )?.outcome === 'won';
}

/** Contact record id → the earliest live lead sharing its phone or e-mail. */
async function leadsOfContacts(pool: Pool, tenantId: string, contactIds: string[]) {
  const { rows } = await pool.query<{ record_id: string; lead_record_id: string | null }>(
    `SELECT c.record_id,
            (SELECT l.record_id FROM sale.crm_record l
              WHERE l.tenant_id = c.tenant_id AND l.entity = 'lead' AND NOT l.deleted
                AND ((nullif(c.fields ->> 'phone', '') IS NOT NULL
                      AND l.fields ->> 'phone' = c.fields ->> 'phone')
                  OR (nullif(c.fields ->> 'email', '') IS NOT NULL
                      AND lower(l.fields ->> 'email') = lower(c.fields ->> 'email')))
              ORDER BY coalesce(l.created_at, l.changed_at), l.record_id
              LIMIT 1) AS lead_record_id
       FROM sale.crm_record c
      WHERE c.tenant_id = $1 AND c.entity = 'contact' AND NOT c.deleted
        AND c.record_id = ANY ($2::text[])`,
    [tenantId, contactIds],
  );
  return new Map(rows.map((row) => [row.record_id, row.lead_record_id]));
}

/** Every won deal of the tenant with its lead link; `inScope` follows `permission`. */
export async function wonDeals(pool: Pool, access: Access, permission: string) {
  const all = await dealRows(pool, access, permission);
  const won = await wonCheck(pool, access.tenantId, all);
  const decode = (entity: string, id: string | null) =>
    id ? recordIdOf(access.tenantId, entity, id) : null;
  const deals = all.filter(won).map((row) => ({
    row,
    lead: decode('lead', row.lead_id),
    contact: decode('contact', row.contact_id),
  }));
  const contactIds = deals.flatMap((deal) => (!deal.lead && deal.contact ? [deal.contact] : []));
  const matched = await leadsOfContacts(pool, access.tenantId, contactIds);
  return deals.map(({ row, lead, contact }): WonDeal => {
    const viaContact = contact ? (matched.get(contact) ?? null) : null;
    return {
      amount: Number(row.amount ?? 0),
      leadRecordId: lead ?? viaContact,
      link: lead ? 'lead_id' : viaContact ? 'contact_match' : null,
      inScope: row.in_scope,
    };
  });
}
