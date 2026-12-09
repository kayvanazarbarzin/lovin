// The broadcast of a campaign touchpoint (T-325, PRD MKT-005). The campaign's approval (by a
// second person with marketing.campaign.approve, never its owner) stands for the broadcast
// approval, so the row is stored approved — created by the campaign owner, approved by the
// campaign's approver — and `broadcast.approved.v1` starts the usual fan-out (consent, address and
// frequency cap per recipient). The caller froze the audience. One broadcast per touchpoint
// (unique), so a touchpoint is never sent twice.
import { createEvent, writeOutbox } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';
import { APPROVE, BROADCAST_APPROVED, MAX_BROADCAST_CONTACTS, usableAccount } from './store.ts';

const RUN = 'campaign-run';

export interface TouchpointBroadcast {
  tenantId: string;
  touchpointId: string;
  accountId: string;
  /** Email subject (the content's title); other channels store none. */
  subject: string;
  text: string;
  contactIds: string[];
  segmentVersionId: string;
  createdBy: string;
  approvedBy: string;
  correlationId: string;
}

export type TouchpointRefusal =
  'ACCOUNT_NOT_USABLE' | 'SEGMENT_EMPTY' | 'SEGMENT_TOO_LARGE' | 'DUPLICATE_BROADCAST';

async function insertApproved(
  tx: ClientBase,
  input: TouchpointBroadcast,
  account: { provider: string; business_unit_id: string | null },
) {
  const { rows } = await tx.query<{ id: string; version: number }>(
    `INSERT INTO chnl.broadcast (tenant_id, account_id, business_unit_id, subject, body,
       contact_ids, segment_version_id, created_by, status, approved_by, approved_at, touchpoint_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'approved', $9, now(), $10)
     ON CONFLICT DO NOTHING RETURNING id, version`,
    [
      input.tenantId,
      input.accountId,
      account.business_unit_id,
      account.provider === 'email' ? input.subject : null,
      input.text,
      input.contactIds,
      input.segmentVersionId,
      input.createdBy,
      input.approvedBy,
      input.touchpointId,
    ],
  );
  return rows[0];
}

async function recordApproved(tx: ClientBase, input: TouchpointBroadcast, id: string) {
  await writeAudit(tx, {
    tenant_id: input.tenantId,
    actor_type: 'system',
    actor_id: RUN,
    action: APPROVE,
    entity_type: 'channels.broadcast',
    entity_id: id,
    changes: { after: { status: 'approved', touchpoint_id: input.touchpointId } },
    outcome: 'success',
    correlation_id: input.correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: input.tenantId,
      event_type: BROADCAST_APPROVED,
      schema_version: 1,
      aggregate_type: 'broadcast',
      aggregate_id: id,
      aggregate_version: 1,
      correlation_id: input.correlationId,
      actor: { type: 'service', id: RUN },
      payload: { broadcast_id: id },
    }),
  );
}

/** The touchpoint's approved broadcast id, or why there is none. */
export async function createTouchpointBroadcast(
  tx: ClientBase,
  input: TouchpointBroadcast,
): Promise<{ id: string } | { refused: TouchpointRefusal }> {
  const account = await usableAccount(tx, input.tenantId, input.accountId);
  if (!account) return { refused: 'ACCOUNT_NOT_USABLE' };
  if (input.contactIds.length === 0) return { refused: 'SEGMENT_EMPTY' };
  if (input.contactIds.length > MAX_BROADCAST_CONTACTS) return { refused: 'SEGMENT_TOO_LARGE' };
  const row = await insertApproved(tx, input, account);
  if (!row) return { refused: 'DUPLICATE_BROADCAST' };
  await recordApproved(tx, input, row.id);
  return { id: row.id };
}
