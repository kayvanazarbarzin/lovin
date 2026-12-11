// Customer groups in `sale.customer_group` (T-537, ADR-006 §8): rows, events and the recompute of
// rule members. A recompute compares membership before and after and writes one
// `crm.customer_group.membership_changed.v1` per account that joined or left, in the caller's
// transaction; manual includes and excludes are never touched by it.
import { recordAggregateId } from '@lavin/crm-adapter';
import { createEvent, writeOutboxBatch, type EventEnvelope } from '@lavin/events';
import type { ClientBase } from 'pg';
import { compileRule, groupRule } from './group-rules.ts';

export const GROUP_EVENT = 'crm.customer_group.changed.v1';
export const MEMBERSHIP_EVENT = 'crm.customer_group.membership_changed.v1';
export const GROUP_KINDS = ['manual', 'rule', 'mixed'] as const;
export type GroupKind = (typeof GROUP_KINDS)[number];

export interface GroupRow {
  id: string;
  tenant_id: string;
  key: string;
  name: string;
  kind: GroupKind;
  rule: unknown;
  version: number;
  computed_version: number;
  created_at: Date;
  updated_at: Date;
}

export interface Actor {
  type: 'user' | 'service';
  id: string;
  correlationId: string;
}

export const GROUP_FIELDS =
  'id, tenant_id, key, name, kind, rule, version, computed_version, created_at, updated_at';

/** Serializes group recomputes and manual changes of one tenant. */
export async function lockGroups(tx: ClientBase, tenantId: string) {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `customer-groups:${tenantId}`,
  ]);
}

export async function liveGroup(tx: ClientBase, tenantId: string, id: string, lock = false) {
  const { rows } = await tx.query<GroupRow>(
    `SELECT ${GROUP_FIELDS} FROM sale.customer_group
      WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, id],
  );
  return rows[0] ?? null;
}

function event(group: GroupRow, actor: Actor, type: string, payload: Record<string, unknown>) {
  return createEvent({
    tenant_id: group.tenant_id,
    event_type: type,
    schema_version: 1,
    aggregate_type: 'crm_customer_group',
    aggregate_id: group.id,
    aggregate_version: group.version,
    correlation_id: actor.correlationId,
    actor: { type: actor.type, id: actor.id },
    payload: { group_id: group.id, key: group.key, ...payload },
  });
}

export async function groupChanged(
  tx: ClientBase,
  group: GroupRow,
  change: { kind: 'created' | 'updated' | 'deleted'; actor: Actor },
) {
  await writeOutboxBatch(tx, [
    event(group, change.actor, GROUP_EVENT, { change: change.kind, kind: group.kind }),
  ]);
}

/** Writes one event per account whose membership differs between `before` and `after`. */
export async function membershipChanged(
  tx: ClientBase,
  group: GroupRow,
  change: { before: Map<string, boolean>; after: Map<string, boolean>; actor: Actor },
) {
  const events: EventEnvelope[] = [];
  for (const recordId of new Set([...change.before.keys(), ...change.after.keys()])) {
    const was = change.before.get(recordId) ?? false;
    const is = change.after.get(recordId) ?? false;
    if (was === is) continue;
    const accountId = recordAggregateId(group.tenant_id, 'account', recordId);
    events.push(
      event(group, change.actor, MEMBERSHIP_EVENT, { account_id: accountId, member: is }),
    );
  }
  if (events.length) await writeOutboxBatch(tx, events);
}

async function members(tx: ClientBase, groupId: string, recordId: string | null) {
  const { rows } = await tx.query<{ record_id: string; member: boolean }>(
    `SELECT record_id, member FROM sale.customer_group_member
      WHERE group_id = $1 AND ($2::text IS NULL OR record_id = $2) FOR UPDATE`,
    [groupId, recordId],
  );
  return new Map(rows.map((row) => [row.record_id, row.member]));
}

/** Accounts the group's rule matches now (all of them, or only `recordId`). */
async function matches(tx: ClientBase, group: GroupRow, recordId: string | null) {
  if (group.kind === 'manual') return [];
  const rule = compileRule(groupRule.parse(group.rule), 3);
  const { rows } = await tx.query<{ record_id: string }>(
    `SELECT record_id FROM sale.crm_record
      WHERE tenant_id = $1 AND entity = 'account' AND NOT deleted
        AND ($2::text IS NULL OR record_id = $2) AND ${rule.text}`,
    [group.tenant_id, recordId, ...rule.values],
  );
  return rows.map((row) => row.record_id);
}

/** A hand include/exclude of one account (null clears it); returns whether it is now a member. */
export async function setManual(
  tx: ClientBase,
  group: GroupRow,
  change: { recordId: string; manual: 'include' | 'exclude' | null; actor: Actor },
) {
  const before = await members(tx, group.id, change.recordId);
  const accountId = recordAggregateId(group.tenant_id, 'account', change.recordId);
  await tx.query(
    `INSERT INTO sale.customer_group_member (tenant_id, group_id, record_id, account_id, manual)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (group_id, record_id) DO UPDATE SET manual = excluded.manual`,
    [group.tenant_id, group.id, change.recordId, accountId, change.manual],
  );
  await tx.query(
    `DELETE FROM sale.customer_group_member
      WHERE group_id = $1 AND record_id = $2 AND NOT matched AND manual IS NULL`,
    [group.id, change.recordId],
  );
  const after = await members(tx, group.id, change.recordId);
  await membershipChanged(tx, group, { before, after, actor: change.actor });
  return after.get(change.recordId) ?? false;
}

/** Re-applies the group's rule to every account, or to one, and records who joined or left. */
export async function recompute(
  tx: ClientBase,
  group: GroupRow,
  options: { actor: Actor; recordId?: string },
) {
  const recordId = options.recordId ?? null;
  const before = await members(tx, group.id, recordId);
  const matched = await matches(tx, group, recordId);
  const accounts = matched.map((id) => recordAggregateId(group.tenant_id, 'account', id));
  await tx.query(
    `INSERT INTO sale.customer_group_member (tenant_id, group_id, record_id, account_id, matched)
     SELECT $1, $2, m.record_id, m.account_id, true
       FROM unnest($3::text[], $4::uuid[]) AS m(record_id, account_id)
     ON CONFLICT (group_id, record_id) DO UPDATE SET matched = true
      WHERE NOT sale.customer_group_member.matched`,
    [group.tenant_id, group.id, matched, accounts],
  );
  await tx.query(
    `UPDATE sale.customer_group_member SET matched = false
      WHERE group_id = $1 AND matched AND NOT (record_id = ANY ($2::text[]))
        AND ($3::text IS NULL OR record_id = $3)`,
    [group.id, matched, recordId],
  );
  await tx.query(
    'DELETE FROM sale.customer_group_member WHERE group_id = $1 AND NOT matched AND manual IS NULL',
    [group.id],
  );
  const after = await members(tx, group.id, recordId);
  await membershipChanged(tx, group, { before, after, actor: options.actor });
}
