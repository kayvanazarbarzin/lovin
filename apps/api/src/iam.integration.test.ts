// @integration — T-346 users and role bindings on the real permission matrix, the Valkey access
// cache and Keycloak with the test AD: the user picker honours the `iam.user.read` scope; role
// changes need a tenant-wide `iam.role.manage`; a role with a sensitive permission waits for a
// second approver; a change is visible on the next request once `authz.changed.v1` bumps the
// cache generation; admin roles are mirrored as Keycloak realm roles (admin OTP).
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createAuthorizer, onAuthzChanged, parseMatrix, seedMatrix } from '@lavin/authz';
import type { EventHandler } from '@lavin/events';
import {
  createTestIssuer,
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  startValkey,
  withClient,
  type LavinDatabase,
  type StartedValkey,
  type TestPerson,
} from '@lavin/test-kit';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { buildApp } from './app.ts';
import { createTokenVerifier } from './auth.ts';
import { createAuditStore } from './modules/audit/index.ts';
import { iamRoutes, onRolesChanged } from './modules/iam/index.ts';
import { deliverAuthzChange, seedIamTenants, type IamSeed } from './test-support/iam.ts';

disableRyukOnWindows();
type Binding = { role_id: string; scope_type: string; scope_id: string | null };
type View = {
  etag: string;
  bindings: Binding[];
  pending: { id: string } | null;
  choices: { roles: { id: string; key: string; sensitive: boolean }[] };
};

let stack: RealmStack;
let database: LavinDatabase;
let valkey: StartedValkey;
let cache: Redis;
let pool: pg.Pool;
let app: FastifyInstance;
let authorizer: ReturnType<typeof createAuthorizer>;
let seed: IamSeed;

beforeAll(async () => {
  [stack, database, valkey] = await Promise.all([
    startRealmStack(),
    startLavinDatabase(),
    startValkey(),
  ]);
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (tx) => {
    await migrate(tx, MIGRATIONS_DIR);
    await seedMatrix(tx, matrix);
  });
  pool = new pg.Pool(database.app);
  cache = new Redis({ host: valkey.host, port: valkey.port, password: valkey.password });
  authorizer = createAuthorizer({ db: pool, cache });
  const issuer = await createTestIssuer();
  seed = await seedIamTenants({ pool, stack, issuer });
  const audit = createAuditStore(pool);
  app = await buildApp({
    verifyToken: createTokenVerifier(
      { issuer: issuer.issuer, audience: 'lavin-api', jwksUrl: issuer.issuer },
      async () => issuer.publicKey,
    ),
    authorizer: { access: (principal) => authorizer.access(principal) },
    audit,
    readiness: {},
    issuer: issuer.issuer,
    modules: [iamRoutes({ pool, audit, directory: stack.directory })],
  });
}, 900_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  cache?.disconnect();
  await Promise.all([stack?.stop(), database?.container.stop(), valkey?.stop()]);
}, 120_000);

function call(who: TestPerson, options: InjectOptions & { ifMatch?: string }) {
  const { ifMatch, ...rest } = options;
  const headers = { ...who.headers, ...(ifMatch ? { 'if-match': ifMatch } : {}) };
  return app.inject({ ...rest, url: `/api/v1${String(options.url)}`, headers });
}
const view = async (who: TestPerson, userId: string) =>
  (await call(who, { method: 'GET', url: `/admin/users/${userId}/roles` })).json() as View;
const put = (who: TestPerson, userId: string, bindings: Binding[], etag: string) =>
  call(who, {
    method: 'PUT',
    url: `/admin/users/${userId}/roles`,
    payload: { bindings },
    ifMatch: `"${etag}"`,
  });
const approve = (who: TestPerson, userId: string, requestId: string) =>
  call(who, {
    method: 'POST',
    url: `/admin/users/${userId}/roles/approve`,
    payload: { request_id: requestId },
  });
const role = (current: View, key: string) =>
  current.choices.roles.find((item) => item.key === key)?.id ?? '';
const tenantWide = (roleId: string): Binding => ({
  role_id: roleId,
  scope_type: 'tenant',
  scope_id: null,
});
const plain = ({ role_id, scope_type, scope_id }: Binding): Binding => ({
  role_id,
  scope_type,
  scope_id,
});
const usernames = async (who: TestPerson, query: string) =>
  (
    (await call(who, { method: 'GET', url: `/admin/users?${query}` })).json() as {
      items: { username: string }[];
    }
  ).items.map((item) => item.username);

const deliver = (handler: EventHandler, userId: string) =>
  deliverAuthzChange(pool, handler, userId);

const realmRoles = async (sub: string) =>
  ((await stack.directory.roles(sub)) as { name: string }[]).map((item) => item.name);

describe('T-346 users and role bindings', () => {
  it('the picker honours the iam.user.read scope; no grant → 403; another tenant sees none', async () => {
    const all = await usernames(seed.people.superAdmin, 'q=ad.sales');
    expect(all).toContain('ad.sales1');
    const first = await call(seed.people.superAdmin, {
      method: 'GET',
      url: '/admin/users?limit=1',
    });
    const page = first.json() as { items: { id: string }[]; next_cursor: string };
    const next = await call(seed.people.superAdmin, {
      method: 'GET',
      url: `/admin/users?limit=1&cursor=${page.next_cursor}`,
    });
    expect((next.json() as { items: { id: string }[] }).items[0]?.id).not.toBe(page.items[0]?.id);
    const teamOnly = await usernames(seed.people.salesManager, 'limit=100');
    const name = (key: string, person: TestPerson) => `${key}-${person.subject.slice(0, 8)}`;
    expect(teamOnly.sort()).toEqual(
      [
        name('sales_manager', seed.people.salesManager),
        name('sales_agent', seed.people.salesAgent),
      ].sort(),
    );
    const refused = await call(seed.people.salesAgent, { method: 'GET', url: '/admin/users' });
    expect(refused.statusCode).toBe(403);
    expect(await usernames(seed.foreignAdmin, `ids=${seed.adUser.id}`)).toEqual([]);
  });

  it('roles: a system admin is refused (403); another tenant gets 404 on every route', async () => {
    const current = await call(seed.people.securityAdmin, {
      method: 'GET',
      url: `/admin/users/${seed.adUser.id}/roles`,
    });
    expect(current.statusCode).toBe(200);
    const { etag } = current.json() as View;
    expect(current.headers['etag']).toBe(`"${etag}"`);
    const requestId = '7d1e2f3a-4b5c-4d6e-8f70-8192a3b4c5d6';
    for (const [who, status] of [
      [seed.people.systemAdmin, 403],
      [seed.foreignAdmin, 404],
    ] as const) {
      expect(
        (await call(who, { method: 'GET', url: `/admin/users/${seed.adUser.id}/roles` }))
          .statusCode,
      ).toBe(status);
      expect((await put(who, seed.adUser.id, [], etag)).statusCode).toBe(status);
      expect((await approve(who, seed.adUser.id, requestId)).statusCode).toBe(status);
    }
  });

  it('a role without sensitive permissions applies at once and shows on the next request', async () => {
    const target = seed.people.salesAgent;
    const me = async () =>
      (
        (await call(target, { method: 'GET', url: '/me' })).json() as {
          permissions: Record<string, string>;
        }
      ).permissions;
    expect(await me()).not.toHaveProperty('analytics.dashboard.view');
    const before = await view(seed.people.securityAdmin, target.id);
    const wanted = [...before.bindings.map(plain), tenantWide(role(before, 'viewer'))];
    const changed = await put(seed.people.securityAdmin, target.id, wanted, before.etag);
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toEqual({ status: 'applied', request_id: null });
    await deliver(onAuthzChanged(authorizer), target.id);
    expect(await me()).toHaveProperty('analytics.dashboard.view');
    const stale = await put(
      seed.people.securityAdmin,
      target.id,
      before.bindings.map(plain),
      before.etag,
    );
    expect(stale.json()).toMatchObject({ status: 412, code: 'BINDINGS_CHANGED' });
  });

  it('a sensitive role waits for a second approver; the Keycloak admin role follows the binding', async () => {
    const before = await view(seed.people.securityAdmin, seed.adUser.id);
    const systemAdmin = role(before, 'system_admin');
    const pending = await put(
      seed.people.securityAdmin,
      seed.adUser.id,
      [tenantWide(systemAdmin)],
      before.etag,
    );
    expect(pending.statusCode).toBe(202);
    const { request_id: requestId } = pending.json() as { request_id: string };
    const waiting = await view(seed.people.securityAdmin, seed.adUser.id);
    expect(waiting.pending?.id).toBe(requestId);
    expect(waiting.bindings).toEqual(before.bindings);
    const self = await approve(seed.people.securityAdmin, seed.adUser.id, requestId);
    expect(self.json()).toMatchObject({ status: 403, code: 'SECOND_APPROVER_REQUIRED' });
    const approved = await approve(seed.people.superAdmin, seed.adUser.id, requestId);
    expect(approved.json()).toEqual({ status: 'applied', request_id: requestId });
    const after = await view(seed.people.superAdmin, seed.adUser.id);
    expect(after.bindings.map(plain)).toEqual([tenantWide(systemAdmin)]);
    const { rows } = await pool.query<{ action: string; status: string }>(
      `SELECT action, changes->>'status' AS status FROM logs.audit_event
        WHERE entity_id = $1 AND action LIKE 'iam.role.%' AND outcome = 'success'
        ORDER BY seq`,
      [seed.adUser.id],
    );
    expect(rows).toEqual([
      { action: 'iam.role.grant', status: 'pending' },
      { action: 'iam.role.approve', status: 'applied' },
      { action: 'iam.role.grant', status: 'applied' },
    ]);

    await deliver(onRolesChanged(stack.directory), seed.adUser.id);
    expect(await realmRoles(seed.adUser.sub)).toContain('system_admin');
    // Removing a role needs no second approver; the realm role goes with it.
    const removed = await put(seed.people.securityAdmin, seed.adUser.id, [], after.etag);
    expect(removed.statusCode).toBe(200);
    await deliver(onRolesChanged(stack.directory), seed.adUser.id);
    expect(await realmRoles(seed.adUser.sub)).not.toContain('system_admin');
  });

  it('refuses own bindings, the break-glass account, unknown roles or scopes; a new edit replaces a pending request', async () => {
    const own = await view(seed.people.superAdmin, seed.people.securityAdmin.id);
    const self = await put(seed.people.securityAdmin, seed.people.securityAdmin.id, [], own.etag);
    expect(self.json()).toMatchObject({ status: 403, code: 'SELF_ROLE_CHANGE' });
    const { rows } = await pool.query<{ id: string }>(
      "SELECT id FROM orgs.user_profile WHERE tenant_id = $1 AND username = 'breakglass'",
      [seed.tenant],
    );
    const breakGlass = rows[0]?.id ?? '';
    const fixed = await put(
      seed.people.securityAdmin,
      breakGlass,
      [],
      (await view(seed.people.securityAdmin, breakGlass)).etag,
    );
    expect(fixed.json()).toMatchObject({ status: 409, code: 'BREAK_GLASS_FIXED' });

    const current = await view(seed.people.securityAdmin, seed.adUser.id);
    const unknownRole = tenantWide('5f0e8d7c-6b5a-4493-8271-605f4e3d2c1b');
    expect(
      (await put(seed.people.securityAdmin, seed.adUser.id, [unknownRole], current.etag)).json(),
    ).toMatchObject({ code: 'UNKNOWN_ROLE' });
    const otherTeam = {
      role_id: role(current, 'viewer'),
      scope_type: 'team',
      scope_id: unknownRole.role_id,
    };
    expect(
      (await put(seed.people.securityAdmin, seed.adUser.id, [otherTeam], current.etag)).json(),
    ).toMatchObject({ code: 'UNKNOWN_SCOPE' });

    // Live call monitoring is given to a named person with a second approver (T-627).
    const sensitive = [tenantWide(role(current, 'call_monitor'))];
    const asked = await put(seed.people.securityAdmin, seed.adUser.id, sensitive, current.etag);
    expect(asked.statusCode).toBe(202);
    const pending = asked.json() as { request_id: string };
    const teamViewer = {
      role_id: role(current, 'viewer'),
      scope_type: 'team',
      scope_id: seed.team,
    };
    expect(
      (await put(seed.people.securityAdmin, seed.adUser.id, [teamViewer], current.etag)).statusCode,
    ).toBe(200);
    const expired = await approve(seed.people.superAdmin, seed.adUser.id, pending.request_id);
    expect(expired.json()).toMatchObject({ status: 404, code: 'REQUEST_NOT_FOUND' });
  });
});
