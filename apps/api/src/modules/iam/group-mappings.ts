// Reads behind /admin/group-mappings (T-347): the tenant's AD group → role mappings, the new ones
// waiting for a second approver (`auth.change_request` kind `group_role_mapping.create`) and what
// a mapping may name.
import type { Pool, PoolClient } from 'pg';
import { roleChoices, scopeChoices } from './bindings.ts';
import type { MappingInput, MappingsView } from './group-schema.ts';

type Queryable = Pick<Pool | PoolClient, 'query'>;
type Mapping = MappingsView['mappings'][number];

export const MAPPING_KIND = 'group_role_mapping.create';

export interface MappingRequest {
  id: string;
  requested_by: string;
  payload: MappingInput;
}

const MAPPING_COLUMNS = 'id, group_ref, role_id, scope_type::text AS scope_type, scope_id';

export async function findMapping(db: Queryable, tenantId: string, mappingId: string) {
  const { rows } = await db.query<Mapping>(
    `SELECT ${MAPPING_COLUMNS} FROM auth.group_role_mapping WHERE tenant_id = $1 AND id = $2`,
    [tenantId, mappingId],
  );
  return rows[0] ?? null;
}

export async function findRequest(db: Queryable, tenantId: string, requestId: string) {
  const { rows } = await db.query<MappingRequest>(
    `SELECT id, requested_by, payload FROM auth.change_request
      WHERE tenant_id = $1 AND id = $2 AND kind = $3 AND status = 'pending'`,
    [tenantId, requestId, MAPPING_KIND],
  );
  return rows[0] ?? null;
}

export async function mappingExists(db: Queryable, tenantId: string, mapping: MappingInput) {
  const { rows } = await db.query(
    `SELECT 1 FROM auth.group_role_mapping
      WHERE tenant_id = $1 AND group_ref = $2 AND role_id = $3 AND scope_type = $4::auth.scope_type
        AND scope_id IS NOT DISTINCT FROM $5::uuid`,
    [tenantId, mapping.group_ref, mapping.role_id, mapping.scope_type, mapping.scope_id],
  );
  return rows.length > 0;
}

/** A pending request for the same mapping, so it is not requested twice. */
export async function samePending(db: Queryable, tenantId: string, mapping: MappingInput) {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM auth.change_request
      WHERE tenant_id = $1 AND kind = $2 AND status = 'pending' AND payload = $3::jsonb`,
    [tenantId, MAPPING_KIND, JSON.stringify(mapping)],
  );
  return rows.length > 0;
}

async function pendingRequests(db: Queryable, tenantId: string) {
  const { rows } = await db.query<MappingRequest & { created_at: string }>(
    `SELECT id, requested_by, payload,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
       FROM auth.change_request WHERE tenant_id = $1 AND kind = $2 AND status = 'pending'
      ORDER BY created_at, id`,
    [tenantId, MAPPING_KIND],
  );
  return rows.map(({ payload, ...request }) => ({ ...payload, ...request }));
}

/** Group names (not DNs) on AD profiles, as the last sync or sign-in saw them. */
async function seenGroups(db: Queryable, tenantId: string) {
  const { rows } = await db.query<{ name: string }>(
    `SELECT DISTINCT g AS name FROM orgs.user_profile p, unnest(p.directory_groups) g
      WHERE p.tenant_id = $1 AND p.source = 'ad' AND g !~* '^cn=' ORDER BY g LIMIT 200`,
    [tenantId],
  );
  return rows.map((row) => row.name);
}

export async function mappingsView(pool: Pool, tenantId: string): Promise<MappingsView> {
  const [mappings, pending, roles, scopes, groups] = await Promise.all([
    pool.query<Mapping>(
      `SELECT ${MAPPING_COLUMNS} FROM auth.group_role_mapping WHERE tenant_id = $1
        ORDER BY group_ref, role_id, scope_type, scope_id NULLS FIRST`,
      [tenantId],
    ),
    pendingRequests(pool, tenantId),
    roleChoices(pool, tenantId),
    scopeChoices(pool, tenantId),
    seenGroups(pool, tenantId),
  ]);
  return { mappings: mappings.rows, pending, choices: { roles, ...scopes, groups } };
}
