// Broadcast drafts and approval (T-211, E10.F9). The creator needs `channels.message.send` and may
// address only contacts they can see (`crm.contact.view` on the CRM projection): hand-picked, or
// the contacts a segment version matches in their scope (T-322), frozen into the draft. Approval needs
// `channels.broadcast.approve` in the broadcast's scope (tenant / business unit of its account) and
// is refused to the creator; it writes `broadcast.approved.v1`, which starts the fan-out.
import { scopeFilter, type Access } from '@lavin/authz';
import { createEvent, writeOutbox } from '@lavin/events';
import type { ClientBase } from 'pg';
import { writeAudit } from '../audit/index.ts';

export const SEND = 'channels.message.send' as const;
export const APPROVE = 'channels.broadcast.approve' as const;
export const BROADCAST_APPROVED = 'broadcast.approved.v1';
export const BROADCAST_PROVIDERS = ['email', 'bale', 'telegram', 'rubika'] as const;
/** Most contacts one broadcast addresses (the `chnl.broadcast.contact_ids` check). */
export const MAX_BROADCAST_CONTACTS = 10_000;

export interface Actor {
  access: Access;
  userId: string;
  correlationId: string;
}

export interface BroadcastRow {
  id: string;
  tenant_id: string;
  account_id: string;
  provider: string;
  status: 'draft' | 'approved';
  created_by: string;
  approved_by: string | null;
  contact_count: number;
  segment_version_id: string | null;
  version: number;
  subject: string | null;
  text: string;
  created_by_name: string | null;
  created_at: Date;
  approved_at: Date | null;
  /** Recipients so far: `requested`, or the suppression reason → count. */
  recipients: Record<string, number>;
}

export interface DraftInput {
  accountId: string;
  /** Exactly one of these two names the audience. */
  contactIds?: string[] | undefined;
  segmentVersionId?: string | undefined;
  subject?: string | undefined;
  text: string;
}

/** A segment version's channel and the contacts it matches in this principal's scope (at most
 * MAX_BROADCAST_CONTACTS + 1); undefined when the principal cannot see the segment. */
export type SegmentSource = (
  db: ClientBase,
  access: Access,
  versionId: string,
) => Promise<{ channel: string; contactIds: string[] } | undefined>;

export type CreateRefusal =
  | 'ACCOUNT_NOT_USABLE'
  | 'SUBJECT_REQUIRED'
  | 'CONTACT_NOT_FOUND'
  | 'UNKNOWN_SEGMENT_VERSION'
  | 'SEGMENT_CHANNEL_MISMATCH'
  | 'SEGMENT_EMPTY'
  | 'SEGMENT_TOO_LARGE';

export async function usableAccount(tx: ClientBase, tenantId: string, accountId: string) {
  const { rows } = await tx.query<{ provider: string; business_unit_id: string | null }>(
    `SELECT provider, business_unit_id FROM chnl.account
      WHERE id = $1 AND tenant_id = $2 AND status = 'active' AND provider = ANY($3)`,
    [accountId, tenantId, BROADCAST_PROVIDERS],
  );
  return rows[0];
}

/** How many of the ids are live contacts this principal may view. */
/** A contact's business unit is its team's (T-566); one CRM owner is both assignee and owner. */
async function visibleContacts(tx: ClientBase, access: Access, ids: string[]) {
  const filter = scopeFilter(access, 'crm.contact.view', {
    columns: {
      tenant: 'r.tenant_id',
      team: 'r.team_id',
      businessUnit: 't.business_unit_id',
      assignee: 'r.owner_user_id',
      owner: 'r.owner_user_id',
    },
    firstParameter: 2,
  });
  const { rows } = await tx.query<{ count: string }>(
    `SELECT count(*) FROM sale.crm_record r LEFT JOIN orgs.team t ON t.id = r.team_id
      WHERE r.entity = 'contact' AND NOT r.deleted AND r.record_id = ANY($1) AND ${filter.text}`,
    [ids, ...filter.values],
  );
  return Number(rows[0]?.count ?? 0);
}

async function auditStatus(tx: ClientBase, actor: Actor, input: { id: string; status: string }) {
  await writeAudit(tx, {
    tenant_id: actor.access.tenantId,
    actor_type: 'user',
    actor_id: actor.userId,
    action: input.status === 'draft' ? SEND : APPROVE,
    entity_type: 'channels.broadcast',
    entity_id: input.id,
    changes: { after: { status: input.status } },
    outcome: 'success',
    correlation_id: actor.correlationId,
  });
}

/** The contacts the draft addresses, all visible to the creator, or why there are none. */
async function audienceOf(
  tx: ClientBase,
  actor: Actor,
  input: { draft: DraftInput; provider: string; segments: SegmentSource },
): Promise<{ contactIds: string[] } | { refused: CreateRefusal }> {
  const { draft } = input;
  if (draft.segmentVersionId === undefined) {
    const contactIds = [...new Set(draft.contactIds ?? [])];
    if ((await visibleContacts(tx, actor.access, contactIds)) !== contactIds.length)
      return { refused: 'CONTACT_NOT_FOUND' };
    return { contactIds };
  }
  const segment = await input.segments(tx, actor.access, draft.segmentVersionId);
  if (!segment) return { refused: 'UNKNOWN_SEGMENT_VERSION' };
  if (segment.channel !== input.provider) return { refused: 'SEGMENT_CHANNEL_MISMATCH' };
  if (segment.contactIds.length === 0) return { refused: 'SEGMENT_EMPTY' };
  if (segment.contactIds.length > MAX_BROADCAST_CONTACTS) return { refused: 'SEGMENT_TOO_LARGE' };
  return { contactIds: segment.contactIds };
}

export async function createDraft(
  tx: ClientBase,
  actor: Actor,
  input: DraftInput,
  segments: SegmentSource,
): Promise<{ id: string } | { refused: CreateRefusal }> {
  const tenantId = actor.access.tenantId;
  const account = await usableAccount(tx, tenantId, input.accountId);
  if (!account) return { refused: 'ACCOUNT_NOT_USABLE' };
  if (account.provider === 'email' && !input.subject) return { refused: 'SUBJECT_REQUIRED' };
  const audience = await audienceOf(tx, actor, {
    draft: input,
    provider: account.provider,
    segments,
  });
  if ('refused' in audience) return audience;
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO chnl.broadcast (tenant_id, account_id, business_unit_id, subject, body,
       contact_ids, segment_version_id, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [
      tenantId,
      input.accountId,
      account.business_unit_id,
      account.provider === 'email' ? input.subject : null,
      input.text,
      audience.contactIds,
      input.segmentVersionId ?? null,
      actor.userId,
    ],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error('broadcast not created');
  await auditStatus(tx, actor, { id, status: 'draft' });
  return { id };
}

/** A `BroadcastRow` of `b`; the counts are read with it, so a list needs no query per row. */
export const BROADCAST_COLUMNS = `b.id, b.tenant_id, b.account_id, a.provider, b.status,
  b.created_by, b.approved_by, cardinality(b.contact_ids) AS contact_count, b.segment_version_id,
  b.version, b.subject, b.body AS text, b.created_at, b.approved_at,
  (SELECT display_name FROM orgs.user_profile WHERE id = b.created_by) AS created_by_name,
  (SELECT coalesce(json_object_agg(o.outcome, o.count), '{}') FROM (
     SELECT coalesce(r.reason, r.status) AS outcome, count(*)::int AS count
       FROM chnl.broadcast_recipient r WHERE r.broadcast_id = b.id GROUP BY 1) o) AS recipients`;

/** The broadcasts a principal may read: the ones they created or may approve (`b`, creator at
 * `$firstParameter`). */
export function readScope(access: Access, firstParameter: number) {
  const filter = scopeFilter(access, APPROVE, {
    columns: { tenant: 'b.tenant_id', businessUnit: 'b.business_unit_id' },
    firstParameter: firstParameter + 1,
  });
  return {
    text: `(b.created_by = $${firstParameter} OR ${filter.text})`,
    values: [access.userId, ...filter.values],
  };
}

/** The broadcast if this principal created it or may approve it; undefined otherwise. */
export async function findBroadcast(
  tx: ClientBase,
  input: { access: Access; id: string; lock?: boolean },
): Promise<BroadcastRow | undefined> {
  const scope = readScope(input.access, 3);
  const { rows } = await tx.query<BroadcastRow>(
    `SELECT ${BROADCAST_COLUMNS}
       FROM chnl.broadcast b JOIN chnl.account a ON a.id = b.account_id
      WHERE b.id = $1 AND b.tenant_id = $2 AND ${scope.text}
      ${input.lock ? 'FOR UPDATE OF b' : ''}`,
    [input.id, input.access.tenantId, ...scope.values],
  );
  return rows[0];
}

/** May this principal approve the broadcast (scope only; the creator check is separate)? */
export async function inApproveScope(tx: ClientBase, access: Access, id: string) {
  const filter = scopeFilter(access, APPROVE, {
    columns: { tenant: 'tenant_id', businessUnit: 'business_unit_id' },
    firstParameter: 2,
  });
  const { rowCount } = await tx.query(
    `SELECT 1 FROM chnl.broadcast WHERE id = $1 AND ${filter.text}`,
    [id, ...filter.values],
  );
  return rowCount === 1;
}

export async function approve(tx: ClientBase, actor: Actor, broadcast: BroadcastRow) {
  await tx.query(
    `UPDATE chnl.broadcast
        SET status = 'approved', approved_by = $2, approved_at = now(), version = version + 1
      WHERE id = $1`,
    [broadcast.id, actor.userId],
  );
  await auditStatus(tx, actor, { id: broadcast.id, status: 'approved' });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: broadcast.tenant_id,
      event_type: BROADCAST_APPROVED,
      schema_version: 1,
      aggregate_type: 'broadcast',
      aggregate_id: broadcast.id,
      aggregate_version: broadcast.version + 1,
      correlation_id: actor.correlationId,
      actor: { type: 'user', id: actor.userId },
      payload: { broadcast_id: broadcast.id },
    }),
  );
}
