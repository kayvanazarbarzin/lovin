// The Lavin-side account switch (T-347): a disabled profile gets no access at all (packages/authz
// `loadAccess`). It is admin-owned; directory sync never changes it.
import type { PoolClient } from 'pg';

/** Version after the change, or null when the profile already had this status. */
export async function setProfileStatus(
  tx: PoolClient,
  profile: { tenantId: string; userId: string; status: 'active' | 'disabled' },
) {
  const { rows } = await tx.query<{ version: number }>(
    `UPDATE orgs.user_profile SET status = $3, version = version + 1
      WHERE tenant_id = $1 AND id = $2 AND status <> $3 RETURNING version`,
    [profile.tenantId, profile.userId, profile.status],
  );
  return rows[0]?.version ?? null;
}
