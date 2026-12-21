// The owner's display name on a single deal or lead (T-592), so the pages show who owns the record
// instead of "me" or "another user". Board cards join the same column in their query.
import type { Pool } from 'pg';

/** Null without an owner, or when the id is not a profile of the tenant. */
export async function ownerName(pool: Pool, tenantId: string, ownerId: string | null) {
  if (!ownerId) return null;
  const { rows } = await pool.query<{ name: string }>(
    'SELECT display_name AS name FROM orgs.user_profile WHERE tenant_id = $1 AND id = $2',
    [tenantId, ownerId],
  );
  return rows[0]?.name ?? null;
}
