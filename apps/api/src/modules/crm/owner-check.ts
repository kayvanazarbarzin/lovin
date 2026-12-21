// Who may own a CRM record (T-584, T-587): a person may when their Access, loaded as a background
// job's is (direct bindings and the groups of their last sync or login), puts the record, with them
// as its owner, in the entity's view scope. A disabled profile may not. Used for a hand-over
// (PATCH /leads/{id}, GET /crm/assignees), the owner an assignment rule names, and the campaign
// owner a public lead form gives its leads.
import { loadAccess } from '@lavin/authz';
import { inScope, type RecordSeat } from '@lavin/crm-adapter';
import type { Pool } from 'pg';

/** Where a record sits; its owner is the person being checked. */
export type Seat = Omit<RecordSeat, 'ownerUserId'>;

export async function mayOwn(
  pool: Pool,
  permission: string,
  seat: Seat,
  person: { id: string; subject: string },
) {
  const access = await loadAccess(pool, {
    kind: 'user',
    tenantId: seat.tenantId,
    subject: person.subject,
    groups: [],
  });
  if (access.userId !== person.id) return false;
  return inScope(access, permission, { ...seat, ownerUserId: person.id });
}

/** The same check by profile id; false for an id that is not a profile of the tenant. */
export async function profileMayOwn(pool: Pool, permission: string, seat: Seat, userId: string) {
  const { rows } = await pool.query<{ subject: string | null }>(
    'SELECT keycloak_sub AS subject FROM orgs.user_profile WHERE tenant_id = $1 AND id = $2',
    [seat.tenantId, userId],
  );
  const subject = rows[0]?.subject;
  return subject ? mayOwn(pool, permission, seat, { id: userId, subject }) : false;
}
