// ERP write requests (T-553, SALE-011; owner 2026-12-16). A seller with `crm.deal.edit` on a won
// deal with product lines asks to send it to the ERP; the request fixes what will be sent (the
// contact, the lines and their totals) and who may approve it (the deal's team, unit and owner). A
// person with `sales.erp_write.approve` in that scope, never the requester, approves or rejects
// it; the worker then sends an approved request once (erp-write-send.ts). Each step is audited and
// written to the outbox in its own transaction.
import { scopeFilter, type Access } from '@lavin/authz';
import type { CrmRecord } from '@lavin/crm-adapter';
import { createEvent, writeOutbox, type Queryable } from '@lavin/events';
import type { ClientBase } from 'pg';
import { z } from 'zod';
import { writeAudit } from '../audit/index.ts';
import { dealLine, type DealLines } from './deal-lines.ts';

export const ERP_WRITE_FEATURE = 'feature.sales.erp_write' as const;
export const ERP_WRITE_APPROVE = 'sales.erp_write.approve' as const;
export const ERP_WRITE_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'sending',
  'sent',
  'failed',
] as const;
/** A deal has at most one request in these states (index `erp_write_once`): it is sent once. */
const ONCE = `('pending', 'approved', 'sending', 'sent')`;

export const erpWritePayload = z.object({
  title: z.string(),
  contact: z.object({ id: z.guid(), name: z.string(), phone: z.string(), email: z.string() }),
  currency: z.string().nullable(),
  lines: z.array(dealLine),
  net_total: z.number(),
  vat_percent: z.number(),
  vat: z.number(),
  gross_total: z.number(),
});
export type ErpWritePayload = z.infer<typeof erpWritePayload>;

const instant = z.iso.datetime().nullable();
export const erpWrite = z.object({
  id: z.guid(),
  deal_id: z.guid(),
  status: z.enum(ERP_WRITE_STATUSES),
  title: z.string(),
  contact_name: z.string(),
  currency: z.string().nullable(),
  lines: z.array(dealLine),
  net_total: z.number(),
  vat_percent: z.number(),
  vat: z.number(),
  gross_total: z.number(),
  requested_by: z.string().nullable(),
  /** The caller asked for it (and so may not approve it). */
  mine: z.boolean(),
  requested_at: z.iso.datetime(),
  decided_by: z.string().nullable(),
  decided_at: instant,
  reject_reason: z.string().nullable(),
  sent_at: instant,
  proforma_number: z.string().nullable(),
  customer_created: z.boolean(),
  failure: z.string().nullable(),
});
export type ErpWriteView = z.infer<typeof erpWrite>;

interface Row {
  id: string;
  deal_id: string;
  status: ErpWriteView['status'];
  payload: ErpWritePayload;
  requested_by: string;
  requested_name: string | null;
  requested_at: Date;
  decided_name: string | null;
  decided_at: Date | null;
  reject_reason: string | null;
  sent_at: Date | null;
  erp_proforma_number: string | null;
  customer_created: boolean;
  failure: string | null;
}

const iso = (value: Date | null) => value?.toISOString() ?? null;

function viewOf(row: Row, userId: string | null | undefined): ErpWriteView {
  const { payload } = row;
  return {
    id: row.id,
    deal_id: row.deal_id,
    status: row.status,
    title: payload.title,
    contact_name: payload.contact.name,
    currency: payload.currency,
    lines: payload.lines,
    net_total: payload.net_total,
    vat_percent: payload.vat_percent,
    vat: payload.vat,
    gross_total: payload.gross_total,
    requested_by: row.requested_name,
    mine: row.requested_by === userId,
    requested_at: row.requested_at.toISOString(),
    decided_by: row.decided_name,
    decided_at: iso(row.decided_at),
    reject_reason: row.reject_reason,
    sent_at: iso(row.sent_at),
    proforma_number: row.erp_proforma_number,
    customer_created: row.customer_created,
    failure: row.failure,
  };
}

const SELECT = `SELECT w.id, w.deal_id, w.status, w.payload, w.requested_by,
       r.display_name AS requested_name, w.requested_at, d.display_name AS decided_name,
       w.decided_at, w.reject_reason, w.sent_at, w.erp_proforma_number, w.customer_created,
       w.failure
  FROM sale.erp_write w
  JOIN orgs.user_profile r ON r.id = w.requested_by
  LEFT JOIN orgs.user_profile d ON d.id = w.decided_by`;
const SCOPE = {
  tenant: 'w.tenant_id',
  team: 'w.team_id',
  businessUnit: 'w.business_unit_id',
  assignee: 'w.owner_user_id',
  owner: 'w.owner_user_id',
};

/** The deal's requests, newest first (the deal page). */
export async function dealErpWrites(db: Queryable, access: Access, dealId: string) {
  const { rows } = await db.query<Row>(
    `${SELECT} WHERE w.tenant_id = $1 AND w.deal_id = $2 ORDER BY w.requested_at DESC LIMIT 20`,
    [access.tenantId, dealId],
  );
  return rows.map((row) => viewOf(row, access.userId));
}

/** Requests of a status inside the approver's scope, oldest first (the approval page). */
export async function scopedErpWrites(
  db: Queryable,
  access: Access,
  filter: { status: ErpWriteView['status']; id?: string },
) {
  const scope = scopeFilter(access, ERP_WRITE_APPROVE, { columns: SCOPE, firstParameter: 3 });
  const byId = filter.id ? `AND w.id = $${String(3 + scope.values.length)}` : '';
  const { rows } = await db.query<Row>(
    `${SELECT} WHERE w.status = $1 AND w.tenant_id = $2 AND ${scope.text} ${byId}
      ORDER BY w.requested_at LIMIT 50`,
    [filter.status, access.tenantId, ...scope.values, ...(filter.id ? [filter.id] : [])],
  );
  return rows.map((row) => viewOf(row, access.userId));
}

export interface WriteActor {
  access: Access;
  userId: string;
  correlationId: string;
}

async function record(
  tx: ClientBase,
  actor: WriteActor,
  entry: { id: string; action: string; eventType: string; changes: Record<string, unknown> },
) {
  const { tenantId } = actor.access;
  await writeAudit(tx, {
    tenant_id: tenantId,
    actor_type: 'user',
    actor_id: actor.userId,
    action: entry.action,
    entity_type: 'sales.erp_write',
    entity_id: entry.id,
    changes: entry.changes,
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
  const event = createEvent({
    tenant_id: tenantId,
    event_type: entry.eventType,
    schema_version: 1,
    aggregate_type: 'erp_write',
    aggregate_id: entry.id,
    aggregate_version: 1,
    correlation_id: actor.correlationId,
    actor: { type: 'user', id: actor.userId },
    payload: { id: entry.id, ...entry.changes },
  });
  await writeOutbox(tx, event);
}

/** What a request sends: the deal's title, its contact and its lines with their totals. */
export function payloadOf(
  deal: CrmRecord,
  contact: { id: string; record: CrmRecord },
  lines: DealLines,
): ErpWritePayload {
  const text = (record: CrmRecord, name: string) =>
    typeof record.fields[name] === 'string' ? (record.fields[name] as string) : '';
  return {
    title: text(deal, 'title'),
    contact: {
      id: contact.id,
      name: text(contact.record, 'title'),
      phone: text(contact.record, 'phone'),
      email: text(contact.record, 'email'),
    },
    currency: lines.currency,
    lines: lines.lines,
    net_total: lines.net_total,
    vat_percent: lines.vat_percent,
    vat: lines.vat,
    gross_total: lines.gross_total,
  };
}

/** A pending request, or null while the deal already has an open one. */
export async function createErpWrite(
  tx: ClientBase,
  actor: WriteActor,
  input: { dealId: string; deal: CrmRecord; payload: ErpWritePayload },
): Promise<string | null> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO sale.erp_write (tenant_id, deal_id, team_id, business_unit_id, owner_user_id,
       payload, requested_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (tenant_id, deal_id) WHERE status IN ${ONCE} DO NOTHING
     RETURNING id`,
    [
      actor.access.tenantId,
      input.dealId,
      input.deal.teamId,
      input.deal.businessUnitId,
      input.deal.ownerUserId,
      JSON.stringify(input.payload),
      actor.userId,
    ],
  );
  const id = rows[0]?.id;
  if (!id) return null;
  const changes = { deal_id: input.dealId, items: input.payload.lines.length, status: 'pending' };
  const eventType = 'sale.erp_write.requested.v1';
  await record(tx, actor, { id, action: 'sales.erp_write.request', eventType, changes });
  return id;
}

export type Decision = { approve: true } | { approve: false; reason: string };

/** Approves or rejects a pending request in the approver's scope that someone else asked for. */
export async function decideErpWrite(
  tx: ClientBase,
  actor: WriteActor,
  input: { id: string; decision: Decision },
): Promise<'not_found' | 'self' | 'not_pending' | 'done'> {
  const scope = scopeFilter(actor.access, ERP_WRITE_APPROVE, { columns: SCOPE, firstParameter: 3 });
  const { rows } = await tx.query<{ status: string; requested_by: string; deal_id: string }>(
    `SELECT w.status, w.requested_by, w.deal_id FROM sale.erp_write w
      WHERE w.tenant_id = $1 AND w.id = $2 AND ${scope.text} FOR UPDATE`,
    [actor.access.tenantId, input.id, ...scope.values],
  );
  const row = rows[0];
  if (!row) return 'not_found';
  if (row.requested_by === actor.userId) return 'self';
  if (row.status !== 'pending') return 'not_pending';
  const { decision } = input;
  const status = decision.approve ? 'approved' : 'rejected';
  await tx.query(
    `UPDATE sale.erp_write SET status = $2, decided_by = $3, decided_at = now(), reject_reason = $4
      WHERE id = $1`,
    [input.id, status, actor.userId, decision.approve ? null : decision.reason],
  );
  const action = `sales.erp_write.${decision.approve ? 'approve' : 'reject'}`;
  const eventType = `sale.erp_write.${status}.v1`;
  await record(tx, actor, {
    id: input.id,
    action,
    eventType,
    changes: { deal_id: row.deal_id, status },
  });
  return 'done';
}
