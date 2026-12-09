// Lead capture forms (ADR-008 §2, PRD MKT-002, T-321): per campaign, which contact fields the
// public page asks for, the consent text the person agrees to, and optionally a `landing` draft
// of the campaign's business unit as the page around it. Scope comes from the campaign. The
// public page finds an active form of a running-or-planned campaign by its code.
import type { Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { landingDraftUnit } from '../content/index.ts';
import type { CampaignRow } from './campaigns.ts';
import {
  insertRow,
  json,
  recordChange,
  updateColumns,
  EDIT,
  type Actor,
  type Patch,
  type UpdateResult,
} from './records.ts';
import { randomCode } from './short-links.ts';

export const FORM_FIELDS = ['full_name', 'phone', 'email', 'company_name'] as const;
export type FormFieldName = (typeof FORM_FIELDS)[number];
export interface FormField {
  name: FormFieldName;
  required: boolean;
}

export interface LeadFormFields {
  title: string;
  fields: FormField[];
  consent_text: string;
  landing_draft_id: string | null;
}
export type LeadFormPatch = Patch<LeadFormFields & { status: 'active' | 'closed' }>;

export interface LeadFormRow extends LeadFormFields {
  id: string;
  campaign_id: string;
  business_unit_id: string;
  code: string;
  status: string;
  version: string;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `x.id, x.campaign_id, x.business_unit_id, x.code, x.title, x.fields,
  x.consent_text, x.landing_draft_id, x.status, x.version, x.created_at, x.updated_at`;

export async function listLeadForms(db: Queryable, campaignId: string) {
  const { rows } = await db.query<LeadFormRow>(
    `SELECT ${COLUMNS} FROM mktg.lead_form x WHERE x.campaign_id = $1 ORDER BY x.created_at, x.id`,
    [campaignId],
  );
  return rows;
}

/** A landing draft, when given, must be one of the campaign's business unit. */
async function landingFits(
  db: Queryable,
  input: { tenantId: string; campaign: CampaignRow; draftId: string | null },
) {
  if (input.draftId === null) return true;
  const unit = await landingDraftUnit(db, { tenantId: input.tenantId, draftId: input.draftId });
  return unit === input.campaign.business_unit_id;
}

function columnsOf(fields: LeadFormPatch) {
  const columns: Record<string, unknown> = {};
  for (const key of ['title', 'consent_text', 'landing_draft_id', 'status'] as const) {
    if (fields[key] !== undefined) columns[key] = fields[key];
  }
  if (fields.fields) columns['fields'] = json(fields.fields);
  return columns;
}

const eventPayload = (row: LeadFormRow) => ({
  lead_form_id: row.id,
  campaign_id: row.campaign_id,
  business_unit_id: row.business_unit_id,
  landing_draft_id: row.landing_draft_id,
  status: row.status,
});

export async function createLeadForm(
  tx: ClientBase,
  actor: Actor,
  input: { campaign: CampaignRow; fields: LeadFormFields },
): Promise<{ kind: 'created'; row: LeadFormRow } | { kind: 'invalid'; code: string }> {
  const { campaign, fields } = input;
  const tenantId = actor.access.tenantId;
  if (!(await landingFits(tx, { tenantId, campaign, draftId: fields.landing_draft_id })))
    return { kind: 'invalid', code: 'UNKNOWN_LANDING_DRAFT' };
  const row = await insertRow<LeadFormRow>(
    tx,
    { table: 'mktg.lead_form', returning: COLUMNS },
    {
      tenant_id: tenantId,
      business_unit_id: campaign.business_unit_id,
      campaign_id: campaign.id,
      code: randomCode(10),
      created_by: actor.actorId,
      ...columnsOf(fields),
    },
  );
  await recordChange(tx, actor, {
    entity: 'lead_form',
    action: EDIT,
    kind: 'created',
    id: row.id,
    version: Number(row.version),
    payload: eventPayload(row),
    changes: { created: true, fields: fields.fields.map((field) => field.name) },
  });
  return { kind: 'created', row };
}

export async function updateLeadForm(
  tx: ClientBase,
  actor: Actor,
  input: { campaign: CampaignRow; id: string; version: number; fields: LeadFormPatch },
): Promise<UpdateResult<LeadFormRow>> {
  const { rows } = await tx.query<LeadFormRow>(
    `SELECT ${COLUMNS} FROM mktg.lead_form x WHERE x.id = $1 AND x.campaign_id = $2 FOR UPDATE`,
    [input.id, input.campaign.id],
  );
  const current = rows[0];
  if (!current) return { kind: 'missing' };
  if (Number(current.version) !== input.version) return { kind: 'stale' };
  const draftId = input.fields.landing_draft_id;
  const fits = (id: string | null) =>
    landingFits(tx, { tenantId: actor.access.tenantId, campaign: input.campaign, draftId: id });
  if (draftId !== undefined && !(await fits(draftId)))
    return { kind: 'invalid', code: 'UNKNOWN_LANDING_DRAFT' };
  const row = await updateColumns<LeadFormRow>(
    tx,
    { table: 'mktg.lead_form', id: input.id, returning: COLUMNS },
    columnsOf(input.fields),
  );
  await recordChange(tx, actor, {
    entity: 'lead_form',
    kind: 'updated',
    id: row.id,
    version: Number(row.version),
    payload: eventPayload(row),
    changes: { fields: Object.keys(input.fields) },
  });
  return { kind: 'updated', row };
}

export interface PublicForm extends Omit<LeadFormFields, 'title'> {
  id: string;
  tenant_id: string;
  title: string;
  campaign_id: string;
  business_unit_id: string;
  team_id: string | null;
  owner_id: string;
}

/** The active form of a campaign that still runs (or is still planned), by its public code. */
export async function findPublicForm(db: Queryable, code: string) {
  const { rows } = await db.query<PublicForm>(
    `SELECT f.id, f.tenant_id, f.title, f.fields, f.consent_text, f.landing_draft_id,
            f.campaign_id, f.business_unit_id, c.team_id, c.owner_id
       FROM mktg.lead_form f JOIN mktg.campaign c ON c.id = f.campaign_id
      WHERE f.code = $1 AND f.status = 'active'
        AND c.status NOT IN ('paused', 'completed', 'cancelled')`,
    [code],
  );
  return rows[0];
}
