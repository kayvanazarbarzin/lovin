import type { Pool, PoolClient } from 'pg';

export interface Identity {
  tenant_id: string;
  keycloak_sub: string;
  username: string;
  display_name: string;
  email: string | null;
  locale: string | null;
  source: 'local' | 'ad';
  directory_groups: string[];
  directory_active: boolean;
  identity_observed_at: Date;
  last_login_at: Date | null;
}
export interface ProfileChange {
  id: string;
  version: number;
  changed: boolean;
}

export async function knownIdentities(pool: Pool, tenantId: string) {
  const active = await pool.query("SELECT 1 FROM orgs.tenant WHERE id=$1 AND status='active'", [
    tenantId,
  ]);
  if (!active.rowCount) throw new Error('active organization missing: run pnpm org:install');
  const { rows } = await pool.query<
    Pick<
      Identity,
      'tenant_id' | 'keycloak_sub' | 'username' | 'display_name' | 'email' | 'locale' | 'source'
    >
  >(
    `SELECT tenant_id, keycloak_sub, username, display_name, email, locale, source
     FROM orgs.user_profile WHERE tenant_id=$1 AND source IN ('ad','local')`,
    [tenantId],
  );
  return new Map(rows.map((row) => [row.keycloak_sub, row]));
}

export async function transaction<T>(pool: Pool, work: (tx: PoolClient) => Promise<T>) {
  const tx = await pool.connect();
  try {
    await tx.query('BEGIN');
    const result = await work(tx);
    await tx.query('COMMIT');
    return result;
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}

export async function saveIdentity(tx: PoolClient, identity: Identity) {
  const displayName = identity.display_name
    .normalize('NFC')
    .replace(/[يى]/gu, 'ی')
    .replace(/ك/gu, 'ک')
    .replace(/\s*\u200c+\s*/gu, '\u200c')
    .replace(/[۰-۹٠-٩]/gu, (digit) => String('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩'.indexOf(digit) % 10))
    .trim();
  identity = {
    ...identity,
    display_name: displayName || identity.username,
    directory_groups: [...new Set(identity.directory_groups)].sort(),
  };
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    JSON.stringify(['orgs.user_profile', identity.tenant_id, identity.keycloak_sub]),
  ]);
  const { rows } = await tx.query<ProfileChange>(SAVE_IDENTITY, [identity]);
  if (!rows.length && identity.last_login_at) {
    await tx.query(
      `UPDATE orgs.user_profile SET last_login_at = $3 WHERE tenant_id = $1 AND keycloak_sub = $2
      AND (last_login_at IS NULL OR last_login_at < $3)`,
      [identity.tenant_id, identity.keycloak_sub, identity.last_login_at],
    );
  }
  return rows[0];
}

// The watermark advances even when membership is unchanged. A bearer issued before an explicit
// directory sync cannot put the old groups back. Local status, teams and BU remain admin-owned.
const SAVE_IDENTITY = `
  WITH incoming AS (SELECT * FROM jsonb_populate_record(NULL::orgs.user_profile, $1::jsonb)),
  previous AS (
    SELECT (p.username, p.display_name, p.email, p.locale, p.source, p.directory_groups, p.directory_active)
       IS DISTINCT FROM (i.username, i.display_name, i.email, i.locale, i.source, i.directory_groups, i.directory_active) AS changed
    FROM orgs.user_profile p JOIN incoming i USING (tenant_id, keycloak_sub)
  )
  INSERT INTO orgs.user_profile AS p
    (tenant_id,keycloak_sub,username,display_name,email,locale,source,directory_groups,directory_active,identity_observed_at,last_login_at)
  SELECT i.tenant_id,i.keycloak_sub,i.username,i.display_name,i.email,i.locale,i.source,i.directory_groups,i.directory_active,i.identity_observed_at,i.last_login_at
    FROM incoming i JOIN orgs.tenant t ON t.id = i.tenant_id AND t.status = 'active'
  ON CONFLICT (tenant_id,keycloak_sub) DO UPDATE SET
    username = excluded.username, display_name = excluded.display_name, email = excluded.email, locale = excluded.locale,
    source = excluded.source, directory_groups = excluded.directory_groups, directory_active = excluded.directory_active,
    identity_observed_at = excluded.identity_observed_at, last_login_at = greatest(p.last_login_at, excluded.last_login_at),
    version = p.version + (SELECT changed::int FROM previous)
  WHERE p.identity_observed_at IS NULL OR excluded.identity_observed_at > p.identity_observed_at
  RETURNING id, version, coalesce((SELECT changed FROM previous), true) AS changed`;

export async function installedSubject(tx: PoolClient, tenantId: string) {
  await tx.query(
    `INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $1::uuid::text, 'لاوین')
    ON CONFLICT (id) DO NOTHING`,
    [tenantId],
  );
  const { rows } = await tx.query<{ break_glass_sub: string | null; status: string }>(
    'SELECT break_glass_sub, status FROM orgs.tenant WHERE id=$1 FOR NO KEY UPDATE',
    [tenantId],
  );
  if (rows[0]?.status !== 'active') throw new Error('installation requires an active tenant');
  return rows[0].break_glass_sub;
}

export async function pinBreakGlass(tx: PoolClient, tenantId: string, subject: string) {
  const profile = await tx.query<{ id: string; version: number }>(
    "SELECT id, version FROM orgs.user_profile WHERE tenant_id=$1 AND keycloak_sub=$2 AND source='local' AND status='active' AND directory_active",
    [tenantId, subject],
  );
  const user = profile.rows[0];
  if (!user) throw new Error('installation requires an active local profile');
  await tx.query('UPDATE orgs.tenant SET break_glass_sub=$2 WHERE id=$1', [tenantId, subject]);
  return user;
}
