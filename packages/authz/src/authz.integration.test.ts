// @integration — needs Docker. Migrated + seeded PostgreSQL; access is loaded as lavin_app and
// scopeFilter runs against a real table.
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { migrate } from '@lavin/db-migrate';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  hasPermission,
  loadAccess,
  parseMatrix,
  scopeFilter,
  seedMatrix,
  type Access,
  type AuthzPrincipal,
} from './index.ts';

disableRyukOnWindows();

const MATRIX = resolve(import.meta.dirname, '../../../docs/security/permission-matrix.csv');
const TENANT = randomUUID();
const OTHER_TENANT = randomUUID();
const NORTH = randomUUID();
const SOUTH = randomUUID();
const TEAM_A = randomUUID();
const TEAM_B = randomUUID();
const TEAM_C = randomUUID();
const ID = {
  manager: randomUUID(),
  agent: randomUUID(),
  marketer: randomUUID(),
  creator: randomUUID(),
  expired: randomUUID(),
  disabled: randomUUID(),
};
const LEAD_VIEW = 'crm.lead.view';

let database: LavinDatabase;
let appPool: pg.Pool;

async function seed(): Promise<ReturnType<typeof seedMatrix>> {
  const matrix = parseMatrix(await readFile(MATRIX, 'utf8'));
  return withClient(database.migrator, (client) => seedMatrix(client, matrix));
}

function user(name: keyof typeof ID, groups: string[] = []): AuthzPrincipal {
  return { kind: 'user', subject: `kc-${name}`, tenantId: TENANT, groups };
}

async function visibleLeads(access: Access): Promise<string[]> {
  const filter = scopeFilter(access, LEAD_VIEW, {
    columns: {
      tenant: 'l.tenant_id',
      businessUnit: 'l.business_unit_id',
      team: 'l.team_id',
      assignee: 'l.assignee_id',
      owner: 'l.owner_id',
    },
  });
  const { rows } = await appPool.query<{ id: string }>(
    `SELECT l.id FROM task.authz_probe l WHERE ${filter.text} ORDER BY l.id`,
    filter.values,
  );
  return rows.map((row) => row.id);
}

/** Org chart, bindings and probe rows (see the test names for who should see what). */
async function prepareFixtures(client: pg.Client): Promise<void> {
  const sql = (text: string, values: unknown[] = []) => client.query(text, values);
  await sql(
    `INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'main', 'اصلی'), ($2, 'other', 'دیگر')`,
    [TENANT, OTHER_TENANT],
  );
  await sql(
    `INSERT INTO orgs.business_unit (id, tenant_id, name) VALUES ($1, $3, 'شمال'), ($2, $3, 'جنوب')`,
    [NORTH, SOUTH, TENANT],
  );
  await sql(
    `INSERT INTO orgs.team (id, tenant_id, business_unit_id, name)
     VALUES ($1, $4, $5, 'A'), ($2, $4, $5, 'B'), ($3, $4, $6, 'C')`,
    [TEAM_A, TEAM_B, TEAM_C, TENANT, NORTH, SOUTH],
  );
  for (const [name, id] of Object.entries(ID)) {
    const unit = name === 'marketer' ? SOUTH : NORTH;
    const status = name === 'disabled' ? 'disabled' : 'active';
    await sql(
      `INSERT INTO orgs.user_profile (id, tenant_id, keycloak_sub, username, display_name, source, business_unit_id, status)
       VALUES ($1, $2, $3, $4, $4, 'local', $5, $6)`,
      [id, TENANT, `kc-${name}`, name, unit, status],
    );
  }
  await sql(`INSERT INTO orgs.team_member (team_id, user_id) VALUES ($1, $2), ($1, $3), ($1, $4)`, [
    TEAM_A,
    ID.manager,
    ID.agent,
    ID.disabled,
  ]);
  const bind = (type: string, principal: string, role: string, validUntil: string | null = null) =>
    sql(
      `INSERT INTO auth.role_binding (tenant_id, principal_type, principal_id, role_id, scope_type, valid_until)
       SELECT $1, $2, $3, id, 'tenant', $5 FROM auth.role WHERE tenant_id IS NULL AND key = $4`,
      [TENANT, type, principal, role, validUntil],
    );
  await bind('user', ID.manager, 'sales_manager');
  await bind('user', ID.agent, 'sales_agent');
  await bind('group', 'lavin-marketing', 'marketing_manager');
  await bind('group', 'lavin-security', 'security_admin');
  await bind('user', ID.creator, 'content_creator');
  await bind('group', 'lavin-brand', 'brand_approver');
  await bind('user', ID.expired, 'sales_manager', '2020-01-01T00:00:00Z');
  await bind('user', ID.disabled, 'sales_manager');
  await bind('service', 'lavin-worker', 'system_admin');
  await sql(
    `INSERT INTO auth.field_policy (tenant_id, entity, field, required_perm, mode)
     VALUES ($1, 'crm.contact', 'phone', 'crm.contact.export', 'mask')`,
    [TENANT],
  );
  await sql(`CREATE TABLE task.authz_probe (id text, tenant_id uuid, business_unit_id uuid,
               team_id uuid, assignee_id uuid, owner_id uuid)`);
  await sql(
    `INSERT INTO task.authz_probe VALUES
       ('a-team-a', $1, $3, $5, NULL, NULL), ('b-team-b', $1, $3, $6, NULL, NULL),
       ('c-team-c-assigned', $1, $4, $7, $8, NULL), ('d-south', $1, $4, NULL, NULL, NULL),
       ('x-other-tenant', $2, $3, $5, $8, NULL)`,
    [TENANT, OTHER_TENANT, NORTH, SOUTH, TEAM_A, TEAM_B, TEAM_C, ID.agent],
  );
}

beforeAll(async () => {
  database = await startLavinDatabase();
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  await seed();
  await withClient(database.migrator, prepareFixtures);
  appPool = new pg.Pool(database.app);
}, 240_000);

afterAll(async () => {
  await appPool?.end();
  await database?.container.stop();
}, 60_000);

describe('seed from docs/security/permission-matrix.csv', () => {
  it('loads 138 permissions × 17 template roles (553 grants, 24 denies)', async () => {
    const { rows } = await appPool.query<Record<string, number>>(
      `SELECT (SELECT count(*)::int FROM auth.permission) AS permissions,
              (SELECT count(*)::int FROM auth.role WHERE tenant_id IS NULL AND is_template) AS roles,
              (SELECT count(*)::int FROM auth.role_permission) AS grants,
              (SELECT count(*)::int FROM auth.role_permission WHERE effect = 'deny') AS denies,
              (SELECT count(*)::int FROM auth.role WHERE name_fa ~ '[آ-ی]') AS persian_names`,
    );
    expect(rows[0]).toEqual({
      permissions: 138, // T-537: crm.group.view|manage; T-503: sales.quota.view|manage; T-553
      roles: 17, // T-627: call_monitor
      grants: 553, // T-537: 12 group grants; T-538: process_admin group view; T-503: 5 quota; T-553: 2; T-627: 1; T-628: 3
      denies: 24,
      persian_names: 17,
    });
  });

  it('is idempotent and keeps template grants edited in the database', async () => {
    const viewerLeadView = `permission_key = 'crm.lead.view'
      AND role_id = (SELECT id FROM auth.role WHERE tenant_id IS NULL AND key = 'viewer')`;
    await appPool.query(
      `UPDATE auth.role_permission SET default_scope = 'own' WHERE ${viewerLeadView}`,
    );
    expect(await seed()).toEqual({ permissionsInserted: 0, rolesInserted: 0, grantsInserted: 0 });
    const { rows } = await appPool.query(
      `SELECT default_scope FROM auth.role_permission WHERE ${viewerLeadView}`,
    );
    expect(rows).toEqual([{ default_scope: 'own' }]);
  });
});

describe('effective permissions from user, group and service bindings', () => {
  it('team scope (sales_manager M): only leads of the user’s teams', async () => {
    expect(await visibleLeads(await loadAccess(appPool, user('manager')))).toEqual(['a-team-a']);
  });

  it('assigned scope (sales_agent A): only leads assigned to the user, never another tenant', async () => {
    const access = await loadAccess(appPool, user('agent'));
    expect(await visibleLeads(access)).toEqual(['c-team-c-assigned']);
  });

  it('business unit scope via a group binding (marketing_manager B)', async () => {
    const access = await loadAccess(appPool, user('marketer', ['lavin-marketing']));
    expect(await visibleLeads(access)).toEqual(['c-team-c-assigned', 'd-south']);
  });

  it('a principal without the permission sees nothing', async () => {
    const access = await loadAccess(appPool, user('creator', ['lavin-security']));
    expect(hasPermission(access, 'iam.user.read')).toBe(true);
    expect(await visibleLeads(access)).toEqual([]);
  });

  it('explicit deny wins: content_creator X beats brand_approver B (AT-16)', async () => {
    const creator = await loadAccess(appPool, user('creator', ['lavin-brand']));
    expect(hasPermission(creator, 'content.draft.approve')).toBe(false);
    const approver = await loadAccess(appPool, user('manager', ['lavin-brand']));
    expect(approver.grants['content.draft.approve']).toEqual([
      [{ scope: 'business_unit', ids: [NORTH] }],
    ]);
  });

  it('expired bindings and disabled profiles grant nothing', async () => {
    expect((await loadAccess(appPool, user('expired'))).grants).toEqual({});
    expect((await loadAccess(appPool, user('disabled', ['lavin-security']))).grants).toEqual({});
  });

  it('service bindings match the client id of service principals only', async () => {
    const service = await loadAccess(appPool, {
      kind: 'service',
      subject: randomUUID(),
      tenantId: TENANT,
      clientId: 'lavin-worker',
      groups: [],
    });
    expect(service.grants['iam.user.read']).toEqual([[]]);
    expect(service.userId).toBeNull();
    const impostor = await loadAccess(appPool, { ...user('manager'), clientId: 'lavin-worker' });
    expect(hasPermission(impostor, 'iam.user.read')).toBe(true); // via sales_manager (M) …
    expect(impostor.grants['iam.user.read']).toEqual([[{ scope: 'team', ids: [TEAM_A] }]]); // … not system_admin (T)
  });

  it('bindings of another tenant never apply', async () => {
    const access = await loadAccess(appPool, { ...user('manager'), tenantId: OTHER_TENANT });
    expect(access.grants).toEqual({});
  });

  it('field policies redact for principals without the required permission', async () => {
    expect((await loadAccess(appPool, user('agent'))).redactions).toEqual({
      'crm.contact': { phone: 'mask' },
    });
    expect((await loadAccess(appPool, user('manager'))).redactions).toEqual({});
  });
});
