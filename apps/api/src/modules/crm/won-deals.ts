// Won deals and the lead each came from, for the campaign ROI report (T-329, PRD AT-15). A deal
// names its lead by `lead_id` (given when it was created); a deal without one is matched through
// its contact: the earliest live lead with the contact's phone or e-mail (both normalized at
// intake). Which link was used goes back with the deal, so the report can show it as provenance.
// Won = the deal's stage has outcome `won` (deal-stages.ts).
import { scopeFilter, type Access } from '@lavin/authz';
import { recordAggregateId, recordIdOf } from '@lavin/crm-adapter';
import type { Pool } from 'pg';
import { dealStageResolver } from './deal-stages.ts';

export type DealLeadLink = 'lead_id' | 'contact_match';

export interface WonDeal {
  /** Corteza record id of the deal. */
  recordId: string;
  amount: number;
  /** Corteza record id of the linked lead (it may have been merged into another since). */
  leadRecordId: string | null;
  link: DealLeadLink | null;
  /** Corteza record id of the deal's contact, if it names one. */
  contactRecordId: string | null;
  /** Inside the caller's scope of the permission the caller asked about. */
  inScope: boolean;
}

interface Row {
  record_id: string;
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
    `SELECT d.record_id, d.pipeline_key, d.pipeline_version, d.stage, d.amount::text AS amount,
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
  const stageOf = await dealStageResolver(pool, access.tenantId, all);
  const won = (row: Row) => stageOf(row)?.outcome === 'won';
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
      recordId: row.record_id,
      amount: Number(row.amount ?? 0),
      leadRecordId: lead ?? viaContact,
      link: lead ? 'lead_id' : viaContact ? 'contact_match' : null,
      contactRecordId: contact,
      inScope: row.in_scope,
    };
  });
}

/**
 * When each won deal was won: its last accepted move onto its current stage (audit trail), else
 * its last change (a deal created on a won stage, or moved before audits named the stage).
 */
export async function wonAtOf(pool: Pool, tenantId: string, recordIds: string[]) {
  const aggregateIds = recordIds.map((id) => recordAggregateId(tenantId, 'deal', id));
  const { rows } = await pool.query<{ record_id: string; won_at: Date }>(
    `SELECT r.record_id,
            coalesce((SELECT max(a.occurred_at) FROM logs.audit_event a
                       WHERE a.tenant_id = r.tenant_id AND a.entity_type = 'deal'
                         AND a.entity_id = w.aggregate_id AND a.outcome = 'success'
                         AND a.action = 'crm.deal.transition'
                         AND a.changes ->> 'to_stage' = r.fields ->> 'stage'),
                     r.changed_at) AS won_at
       FROM unnest($2::text[], $3::text[]) AS w(record_id, aggregate_id)
       JOIN sale.crm_record r
         ON r.tenant_id = $1 AND r.entity = 'deal' AND r.record_id = w.record_id`,
    [tenantId, recordIds, aggregateIds],
  );
  return new Map(rows.map((row) => [row.record_id, row.won_at]));
}

/** Whether a deal naming the contact was won at or after `since` (nurture branches, T-514). */
export async function contactWonSince(
  pool: Pool,
  input: { tenantId: string; contactRecordId: string; since: Date },
) {
  const contact = recordAggregateId(input.tenantId, 'contact', input.contactRecordId);
  const { rows } = await pool.query<Row>(
    `SELECT d.record_id, d.pipeline_key, d.pipeline_version, d.stage, d.amount::text AS amount,
            r.fields ->> 'lead_id' AS lead_id, r.fields ->> 'contact_id' AS contact_id,
            true AS in_scope
       FROM sale.deal d
       JOIN sale.crm_record r
         ON r.tenant_id = d.tenant_id AND r.entity = 'deal' AND r.record_id = d.record_id
      WHERE d.tenant_id = $1 AND lower(r.fields ->> 'contact_id') = $2`,
    [input.tenantId, contact],
  );
  const stageOf = await dealStageResolver(pool, input.tenantId, rows);
  const won = rows.filter((row) => stageOf(row)?.outcome === 'won').map((row) => row.record_id);
  if (!won.length) return false;
  const wonAt = await wonAtOf(pool, input.tenantId, won);
  return [...wonAt.values()].some((at) => at.getTime() >= input.since.getTime());
}
