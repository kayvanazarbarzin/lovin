// The account names of a lead list page (T-599), read in one query from the account projection
// inside the caller's `crm.account.view` scope; a name follows the `crm.account` field policy. An
// account out of that scope, or whose name a policy hides, gets no name. No account is asked for
// by id, so nothing here is a denial to audit.
import { applyFieldPolicy, type Access } from '@lavin/authz';
import { recordAggregateId, recordIdOf } from '@lavin/crm-adapter';
import type { Pool } from 'pg';
import { accountScope, LIVE, NAME, TEAM_JOIN } from './group-accounts.ts';
import type { Lead } from './schema.ts';

/** Lavin account id → the name the caller may see. */
export async function accountNames(pool: Pool, access: Access, accountIds: string[]) {
  const names = new Map<string, string>();
  const recordIds = [...new Set(accountIds)]
    .map((id) => recordIdOf(access.tenantId, 'account', id))
    .filter((id) => id !== null);
  if (recordIds.length === 0) return names;
  const scope = accountScope(access, 3);
  const { rows } = await pool.query<{ record_id: string; name: string }>(
    `SELECT r.record_id, ${NAME} AS name FROM sale.crm_record r ${TEAM_JOIN}
      WHERE ${LIVE} AND r.record_id = ANY($2::text[]) AND ${scope.text}`,
    [access.tenantId, recordIds, ...scope.values],
  );
  for (const row of rows) {
    const name = applyFieldPolicy(access, 'crm.account', { name: row.name })['name'];
    if (typeof name === 'string' && name)
      names.set(recordAggregateId(access.tenantId, 'account', row.record_id), name);
  }
  return names;
}

/** The page's leads, each with `account_name` when the caller may see its account's name. */
export async function withAccountNames(pool: Pool, access: Access, leads: Lead[]) {
  // A lead whose `account_id` the contact field policy hides has none here, so no name either.
  const ids = leads.flatMap((item) => (item.account_id ? [item.account_id] : []));
  const names = await accountNames(pool, access, ids);
  return leads.map((item) => {
    const name = item.account_id ? names.get(item.account_id) : undefined;
    return name ? { ...item, account_name: name } : item;
  });
}
