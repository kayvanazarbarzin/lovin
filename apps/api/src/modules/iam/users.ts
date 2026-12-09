// The user picker (T-346): profiles of the caller's tenant inside their `iam.user.read` scope
// (tenant, business unit, or the teams they belong to), by username, keyset-paged.
import { scopeFilter, type Access } from '@lavin/authz';
import { normalizePersian } from '@lavin/i18n';
import type { Pool, PoolClient } from 'pg';
import type { UserSummary } from './user-schema.ts';

type Queryable = Pick<Pool | PoolClient, 'query'>;

export const USER_COLUMNS = `p.id, p.username, p.display_name, p.email, p.source, p.status,
  p.directory_active`;

export interface UserQuery {
  q?: string | undefined;
  ids?: string[] | undefined;
  cursor?: string | undefined;
  limit: number;
}

function decodeCursor(cursor: string | undefined) {
  if (!cursor) return null;
  const [username, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('\n');
  return username !== undefined && id && /^[0-9a-f-]{36}$/i.test(id) ? { username, id } : null;
}

const encodeCursor = (user: UserSummary) =>
  Buffer.from(`${user.username}\n${user.id}`, 'utf8').toString('base64url');

export async function listUsers(db: Queryable, access: Access, query: UserQuery) {
  // A user belongs to several teams: the scope is checked on the profile × membership rows.
  const scope = scopeFilter(access, 'iam.user.read', {
    columns: { tenant: 's.tenant_id', businessUnit: 's.business_unit_id', team: 'm.team_id' },
    firstParameter: 6,
  });
  const cursor = decodeCursor(query.cursor);
  const search = query.q ? normalizePersian(query.q).toLowerCase() : null;
  const { rows } = await db.query<UserSummary>(
    `SELECT ${USER_COLUMNS} FROM orgs.user_profile p
      WHERE p.source <> 'service'
        AND ($1::text IS NULL OR strpos(lower(p.username), $1) > 0
             OR strpos(lower(p.display_name), $1) > 0 OR strpos(lower(coalesce(p.email, '')), $1) > 0)
        AND ($2::uuid[] IS NULL OR p.id = ANY($2))
        AND ($3::text IS NULL OR (p.username, p.id) > ($3, $4::uuid))
        AND p.id IN (SELECT s.id FROM orgs.user_profile s
                       LEFT JOIN orgs.team_member m ON m.user_id = s.id WHERE ${scope.text})
      ORDER BY p.username, p.id LIMIT $5`,
    [
      search,
      query.ids ?? null,
      cursor?.username ?? null,
      cursor?.id ?? null,
      query.limit + 1,
      ...scope.values,
    ],
  );
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    items: page,
    next_cursor: rows.length > query.limit && last ? encodeCursor(last) : null,
  };
}
