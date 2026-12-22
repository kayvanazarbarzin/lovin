// Accounts seen through customer groups (T-537), read from the account projection and always
// inside the caller's `crm.account.view` scope: a rule's preview, a group's members, the member
// counts of the group list and the account list filtered by a group. `groupsOf` is the
// membership other modules read (crm index).
import { scopeFilter, type Access } from '@lavin/authz';
import { recordAggregateId, type CrmRecord } from '@lavin/crm-adapter';
import type { ClientBase, Pool } from 'pg';
import { compileRule, type GroupRule } from './group-rules.ts';

// An account's business unit is its team's (T-566), as for deals (T-564): the projection has no
// unit column and teams never change unit.
const SCOPE_COLUMNS = {
  tenant: 'r.tenant_id',
  team: 'r.team_id',
  businessUnit: 't.business_unit_id',
  assignee: 'r.owner_user_id',
  owner: 'r.owner_user_id',
};
// Also read by the lead list's account names (`lead-accounts.ts`, T-599).
export const NAME = "coalesce(r.fields->>'title', '')";
export const LIVE = "r.tenant_id = $1 AND r.entity = 'account' AND NOT r.deleted";
export const TEAM_JOIN = 'LEFT JOIN orgs.team t ON t.id = r.team_id';

export function accountScope(access: Access, first: number) {
  return scopeFilter(access, 'crm.account.view', { columns: SCOPE_COLUMNS, firstParameter: first });
}

/** Opaque keyset cursor: the sort values of the last row of a page. */
export const cursor = {
  encode: (values: string[]) => Buffer.from(JSON.stringify(values)).toString('base64url'),
  decode(text: string | undefined, size: number): string[] | null {
    if (!text) return null;
    try {
      const values: unknown = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
      const ok = Array.isArray(values) && values.length === size;
      return ok && values.every((value) => typeof value === 'string') ? values : null;
    } catch {
      return null;
    }
  },
};

export async function previewAccounts(pool: Pool, access: Access, rule: GroupRule) {
  const compiled = compileRule(rule, 2, 'r.');
  const scope = accountScope(access, 2 + compiled.values.length);
  const { rows } = await pool.query<{ record_id: string; name: string; total: string }>(
    `SELECT r.record_id, ${NAME} AS name, count(*) OVER () AS total
       FROM sale.crm_record r ${TEAM_JOIN}
      WHERE ${LIVE} AND ${compiled.text}
        AND ${scope.text}
      ORDER BY 2, 1 LIMIT 50`,
    [access.tenantId, ...compiled.values, ...scope.values],
  );
  return {
    total: Number(rows[0]?.total ?? 0),
    items: rows.map((row) => ({
      account_id: recordAggregateId(access.tenantId, 'account', row.record_id),
      name: row.name,
    })),
  };
}

export async function memberCounts(pool: Pool, access: Access) {
  const scope = accountScope(access, 2);
  const { rows } = await pool.query<{ group_id: string; members: number }>(
    `SELECT m.group_id, count(*)::int AS members FROM sale.customer_group_member m
       JOIN sale.crm_record r ON r.tenant_id = m.tenant_id AND r.entity = 'account'
        AND r.record_id = m.record_id ${TEAM_JOIN}
      WHERE ${LIVE} AND m.member AND ${scope.text} GROUP BY m.group_id`,
    [access.tenantId, ...scope.values],
  );
  return new Map(rows.map((row) => [row.group_id, row.members]));
}

export interface MemberQuery {
  groupId: string;
  excluded: boolean;
  limit: number;
  after: string[] | null;
}

/** Members (or hand-excluded accounts) of a group, by name, one page. */
export async function groupMembers(pool: Pool, access: Access, query: MemberQuery) {
  const scope = accountScope(access, 6);
  const { rows } = await pool.query<{ record_id: string; name: string; manual: string | null }>(
    `SELECT r.record_id, ${NAME} AS name, m.manual FROM sale.customer_group_member m
       JOIN sale.crm_record r ON r.tenant_id = m.tenant_id AND r.entity = 'account'
        AND r.record_id = m.record_id ${TEAM_JOIN}
      WHERE ${LIVE} AND m.group_id = $2
        AND (CASE WHEN $3 THEN m.manual = 'exclude' ELSE m.member END)
        AND ($4::text IS NULL OR (${NAME}, r.record_id) > ($4, $5)) AND ${scope.text}
      ORDER BY 2, 1 LIMIT ${query.limit + 1}`,
    [
      access.tenantId,
      query.groupId,
      query.excluded,
      query.after?.[0] ?? null,
      query.after?.[1] ?? null,
      ...scope.values,
    ],
  );
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => ({
      account_id: recordAggregateId(access.tenantId, 'account', row.record_id),
      name: row.name,
      source: (row.manual ?? 'rule') as 'rule' | 'include' | 'exclude',
    })),
    next_cursor:
      rows.length > query.limit && last ? cursor.encode([last.name, last.record_id]) : null,
  };
}

export interface AccountPageQuery {
  groupId: string;
  limit: number;
  after: string[] | null;
  /** Exact matches on account fields (names from the list's query schema). */
  exact: Record<string, string>;
  ownerId?: string | undefined;
  text?: string | undefined;
}

const CREATED = 'coalesce(r.created_at, r.changed_at)';

function pageConditions(query: AccountPageQuery, values: unknown[]) {
  const add = (value: unknown) => `$${values.push(value)}`;
  const where: string[] = [];
  for (const [field, value] of Object.entries(query.exact))
    if (/^[a-z_]{1,40}$/u.test(field)) where.push(`r.fields->>'${field}' = ${add(value)}`);
  if (query.ownerId) where.push(`r.owner_user_id = ${add(query.ownerId)}`);
  if (query.text)
    where.push(`${NAME} ILIKE ${add('%' + query.text.replace(/[\\%_]/gu, '\\$&') + '%')}`);
  if (query.after)
    where.push(
      `(${CREATED}, r.record_id) < (${add(query.after[0])}::timestamptz, ${add(query.after[1])})`,
    );
  return where;
}

interface ProjectedAccount {
  record_id: string;
  revision: number;
  team_id: string | null;
  business_unit_id: string | null;
  owner_user_id: string | null;
  fields: Record<string, unknown>;
  created: Date;
}

/** GET /accounts?group=: the group's members in the caller's scope, newest first, one page. */
export async function groupAccountPage(pool: Pool, access: Access, query: AccountPageQuery) {
  const values: unknown[] = [access.tenantId, query.groupId];
  const where = pageConditions(query, values);
  const scope = accountScope(access, values.length + 1);
  const { rows } = await pool.query<ProjectedAccount>(
    `SELECT r.record_id, r.revision, r.team_id, t.business_unit_id, r.owner_user_id, r.fields,
            ${CREATED} AS created
       FROM sale.crm_record r JOIN sale.customer_group_member m ON m.tenant_id = r.tenant_id
        AND m.group_id = $2 AND m.record_id = r.record_id AND m.member ${TEAM_JOIN}
      WHERE ${[LIVE, ...where, scope.text].join(' AND ')}
      ORDER BY ${CREATED} DESC, r.record_id DESC LIMIT ${query.limit + 1}`,
    [...values, ...scope.values],
  );
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  const items: CrmRecord[] = page.map((row) => ({
    id: row.record_id,
    revision: row.revision,
    tenantId: access.tenantId,
    teamId: row.team_id,
    businessUnitId: row.business_unit_id,
    ownerUserId: row.owner_user_id,
    fields: row.fields,
    createdAt: row.created.toISOString(),
    updatedAt: null,
    deletedAt: null,
  }));
  const more = rows.length > query.limit && last;
  return {
    items,
    nextCursor: more ? cursor.encode([last.created.toISOString(), last.record_id]) : null,
  };
}

/** Keys of the live groups the account belongs to now (T-538 rules read this). */
export async function groupsOf(db: Pool | ClientBase, tenantId: string, accountId: string) {
  const { rows } = await db.query<{ key: string }>(
    `SELECT g.key FROM sale.customer_group_member m
       JOIN sale.customer_group g ON g.id = m.group_id AND g.deleted_at IS NULL
      WHERE m.tenant_id = $1 AND m.account_id = $2 AND m.member ORDER BY g.key`,
    [tenantId, accountId],
  );
  return rows.map((row) => row.key);
}
