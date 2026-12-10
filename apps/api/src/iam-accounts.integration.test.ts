// @integration — T-347 on the real permission matrix, the Valkey access cache, Keycloak with the
// test AD and a GreenMail on Keycloak's network: an AD group mapping grants its role after the
// directory sync (a sensitive one after a second approver, mirrored as the Keycloak admin role);
// local accounts get a temporary password or an e-mailed link; a disabled account's token is
// refused and its sessions are closed; each route is denied without its tenant-wide permission.
import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { onRolesChanged } from './modules/iam/index.ts';
import { adminApi } from '../../../tools/keycloak-realm/src/admin-api.ts';
import { keycloakLogin, MAIL_HOST, notifyMailAccount } from './test-support/iam-accounts.ts';
import {
  MAIL_FROM,
  startAccountsHarness,
  type AccountsHarness,
  type Who,
} from './test-support/iam-harness.ts';

disableRyukOnWindows();
let h: AccountsHarness;

beforeAll(async () => {
  h = await startAccountsHarness();
}, 900_000);

afterAll(async () => {
  await h?.stop();
}, 120_000);

describe('T-347 deny tests', () => {
  it('every route needs its tenant-wide permission; another tenant gets 404', async () => {
    const id = h.seed.adUser.id;
    const other = '00000000-0000-4000-8000-000000000001';
    const mapping = {
      group_ref: 'lavin-sales',
      role_id: other,
      scope_type: 'tenant',
      scope_id: null,
    };
    const user = {
      username: 'denied.user',
      first_name: 'رد',
      last_name: 'شده',
      password: { method: 'temporary', value: 'Unused-Password-1' },
    };
    const routes: InjectOptions[] = [
      { method: 'GET', url: '/admin/group-mappings' },
      { method: 'POST', url: '/admin/group-mappings', payload: mapping },
      { method: 'DELETE', url: `/admin/group-mappings/${other}` },
      { method: 'POST', url: `/admin/group-mappings/requests/${other}/approve` },
      { method: 'POST', url: `/admin/group-mappings/requests/${other}/reject` },
      { method: 'POST', url: '/admin/users', payload: user },
      { method: 'POST', url: `/admin/users/${id}/password`, payload: { method: 'email' } },
      { method: 'PUT', url: `/admin/users/${id}/status`, payload: { status: 'disabled' } },
      { method: 'POST', url: `/admin/users/${id}/sessions/revoke` },
    ];
    for (const who of [
      h.seed.people.salesAgent,
      h.seed.people.systemAdmin,
      h.seed.people.salesManager,
    ])
      for (const route of routes) expect((await h.call(who, route)).statusCode).toBe(403);
    for (const route of routes.slice(2, 5).concat(routes.slice(6)))
      expect((await h.call(h.seed.foreignAdmin, route)).statusCode).toBe(404);
    expect(await h.realmRoles(h.seed.adUser.sub)).not.toContain('security_admin');
  });
});

describe('T-347 local accounts and sessions', () => {
  it('temporary password, disable refuses the token and ends sessions, revoke ends sessions', async () => {
    const { superAdmin, securityAdmin } = h.seed.people;
    const first = 'Temp-Password-2026';
    const changed = 'Changed-Password-2026';
    const user = { username: 'Local.Agent', first_name: 'سارا', last_name: 'محلی', email: null };
    const create = (payload: object) =>
      h.call(superAdmin, { method: 'POST', url: '/admin/users', payload });
    const weak = await create({
      ...user,
      username: 'local.agent2',
      password: { method: 'temporary', value: 'local.agent2' },
    });
    expect(weak.json()).toMatchObject({ code: 'PASSWORD_POLICY' });
    const created = await create({ ...user, password: { method: 'temporary', value: first } });
    expect(created.statusCode).toBe(201);
    const { id } = created.json() as { id: string };
    expect(created.json()).toMatchObject({ password: 'set' });
    expect(
      (await create({ ...user, password: { method: 'temporary', value: first } })).json(),
    ).toMatchObject({
      code: 'ACCOUNT_EXISTS',
    });
    const sub = await h.subjectOf(id);
    // Viewer permissions are team-scoped.
    await h.pool.query('INSERT INTO orgs.team_member (team_id, user_id) VALUES ($1, $2)', [
      h.seed.team,
      id,
    ]);
    const roles = await h.roleIds();
    const etag = (await h.call(superAdmin, { url: `/admin/users/${id}/roles` })).json() as {
      etag: string;
    };
    const viewer = { role_id: roles['viewer'], scope_type: 'tenant', scope_id: null };
    const editor = { headers: { ...superAdmin.headers, 'if-match': `"${etag.etag}"` } };
    const granted = await h.call(editor, {
      method: 'PUT',
      url: `/admin/users/${id}/roles`,
      payload: { bindings: [viewer] },
    });
    expect(granted.statusCode).toBe(200);
    const signIn = (password: string, newPassword?: string) =>
      keycloakLogin(h.stack, {
        username: 'local.agent',
        password,
        ...(newPassword ? { newPassword } : {}),
      });
    expect(await signIn(first)).toEqual({ kind: 'password-update-required' });
    const tokens = await signIn(first, changed);
    if (tokens.kind !== 'tokens') throw new Error('expected the first sign-in');
    const local = { headers: { authorization: `Bearer ${tokens.accessToken}` } };
    expect((await h.permissions(local))['analytics.dashboard.view']).toBeDefined();
    expect(await h.stack.directory.sessionCount(sub)).toBeGreaterThan(0);
    const status = (who: Who, target: string, value: string) =>
      h.call(who, {
        method: 'PUT',
        url: `/admin/users/${target}/status`,
        payload: { status: value },
      });
    expect((await status(securityAdmin, id, 'disabled')).json()).toEqual({ status: 'disabled' });
    expect(await h.stack.directory.sessionCount(sub)).toBe(0);
    await h.dropCache(id);
    expect(await h.permissions(local)).toEqual({});
    expect((await signIn(changed)).kind).toBe('failed');
    expect((await status(superAdmin, superAdmin.id, 'disabled')).json()).toMatchObject({
      code: 'SELF_ACCOUNT_CHANGE',
    });
    const breakGlass = await h.pool.query(
      "SELECT id FROM orgs.user_profile WHERE username = 'breakglass'",
    );
    expect(
      (await status(superAdmin, String(breakGlass.rows[0]?.id), 'disabled')).json(),
    ).toMatchObject({
      code: 'BREAK_GLASS_FIXED',
    });
    expect((await status(securityAdmin, id, 'active')).statusCode).toBe(200);
    expect((await signIn(changed)).kind).toBe('tokens');
    expect(await h.stack.directory.sessionCount(sub)).toBeGreaterThan(0);
    const revoke = await h.call(superAdmin, {
      method: 'POST',
      url: `/admin/users/${id}/sessions/revoke`,
    });
    expect(revoke.statusCode).toBe(204);
    expect(await h.stack.directory.sessionCount(sub)).toBe(0);
    const adReset = await h.call(superAdmin, {
      method: 'POST',
      url: `/admin/users/${h.seed.adUser.id}/password`,
      payload: { method: 'temporary', value: first },
    });
    expect(adReset.json()).toMatchObject({ code: 'NOT_LOCAL_ACCOUNT' });
    const [createdRow] = await h.auditRows('iam.user.create');
    expect(createdRow?.changes).toEqual({ status: 'active', password_method: 'temporary' });
    for (const action of ['iam.user.disable', 'iam.user.enable', 'iam.session.revoke'])
      expect((await h.auditRows(action)).map((row) => row.entity_id)).toContain(id);
    const all = await h.pool.query('SELECT changes::text AS text FROM logs.audit_event');
    expect(all.rows.some((row: { text: string }) => row.text.includes(first))).toBe(false);
  }, 120_000);

  it('Keycloak mails password links through the notification account, never in plain text', async () => {
    const { superAdmin } = h.seed.people;
    const address = 'mail.user@lavin.test';
    const create = (payload: object) =>
      h.call(superAdmin, { method: 'POST', url: '/admin/users', payload });
    const base = { username: 'mail.user', first_name: 'نامه', last_name: 'کاربر' };
    expect(
      (await create({ ...base, email: null, password: { method: 'email' } })).json(),
    ).toMatchObject({ code: 'EMAIL_REQUIRED' });
    // No mail server yet: the account exists, the link did not go out.
    const created = await create({ ...base, email: address, password: { method: 'email' } });
    expect(created.json()).toMatchObject({ password: 'email_failed' });
    await notifyMailAccount(
      { pool: h.pool, kek: h.kek },
      { tenant: h.seed.tenant, from: MAIL_FROM },
    );
    await h.mailSettingChanged();
    const realm = await adminApi(h.stack.keycloakUrl, h.stack.secrets.adminPassword).get<{
      smtpServer: Record<string, string>;
    }>('');
    expect(realm.smtpServer).toMatchObject({
      host: MAIL_HOST,
      port: '3025',
      from: MAIL_FROM,
      auth: 'true',
      user: MAIL_FROM,
      ssl: 'false',
      starttls: 'true',
    });
    // The test server offers no STARTTLS: Keycloak refuses rather than send the link in plain text.
    const { id } = created.json() as { id: string };
    const reset = await h.call(superAdmin, {
      method: 'POST',
      url: `/admin/users/${id}/password`,
      payload: { method: 'email' },
    });
    expect(reset.json()).toMatchObject({ code: 'EMAIL_NOT_SENT' });
    // GreenMail creates a mailbox on the first delivery: there is none.
    await expect(h.mail.inbox(address)).rejects.toThrow('HTTP 400');
  }, 120_000);
});

describe('T-347 AD group mappings', () => {
  it('a mapped group grants its role after the sync; a sensitive one waits for a second approver', async () => {
    const roles = await h.roleIds();
    const login = await keycloakLogin(h.stack, {
      username: 'ad.sales1',
      password: h.stack.secrets.adUserPassword,
    });
    if (login.kind !== 'tokens') throw new Error('expected an AD sign-in');
    const adUser = { headers: { authorization: `Bearer ${login.accessToken}` } };
    expect((await h.permissions(adUser))['admin.audit.read']).toBeUndefined();
    const ops = {
      group_ref: 'lavin-ops',
      role_id: roles['security_admin'],
      scope_type: 'tenant',
      scope_id: null,
    };
    const { superAdmin, securityAdmin } = h.seed.people;
    const post = (who: Who, payload: object) =>
      h.call(who, { method: 'POST', url: '/admin/group-mappings', payload });
    const pending = await post(superAdmin, ops);
    expect(pending.statusCode).toBe(202);
    const requestId = (pending.json() as { request_id: string }).request_id;
    expect((await post(superAdmin, ops)).json()).toMatchObject({ code: 'REQUEST_PENDING' });
    const approve = (who: Who, id: string) =>
      h.call(who, { method: 'POST', url: `/admin/group-mappings/requests/${id}/approve` });
    expect((await approve(superAdmin, requestId)).json()).toMatchObject({
      code: 'SECOND_APPROVER_REQUIRED',
    });
    const applied = await approve(securityAdmin, requestId);
    expect(applied.json()).toMatchObject({ status: 'applied', request_id: requestId });
    const mappingId = (applied.json() as { id: string }).id;
    expect((await post(superAdmin, ops)).json()).toMatchObject({ code: 'MAPPING_EXISTS' });
    // Not a member yet: the mapping changes nothing for ad.sales1.
    await h.dropCache(mappingId);
    expect((await h.permissions(adUser))['admin.audit.read']).toBeUndefined();
    expect(await h.samba('add', 'lavin-ops')).toBe(0);
    expect(await h.samba('addmembers', 'lavin-ops', 'ad.sales1')).toBe(0);
    await h.syncDirectory();
    await h.dropCache(h.seed.adUser.id);
    expect((await h.permissions(adUser))['admin.audit.read']).toBe('tenant');
    await h.deliver(onRolesChanged(h.stack.directory), h.seed.adUser.id);
    expect(await h.realmRoles(h.seed.adUser.sub)).toContain('security_admin');
    // A DN is stored in one spelling and a plain role applies at once.
    const dn = {
      ...ops,
      group_ref: 'CN=Lavin-Sales,CN=Users,DC=lavin,DC=test',
      role_id: roles['viewer'],
    };
    expect((await post(superAdmin, dn)).statusCode).toBe(201);
    const view = (await h.call(superAdmin, { url: '/admin/group-mappings' })).json() as {
      mappings: { group_ref: string }[];
      choices: { groups: string[] };
    };
    expect(view.mappings.map((item) => item.group_ref)).toContain(
      'cn=lavin-sales,cn=users,dc=lavin,dc=test',
    );
    expect(view.choices.groups).toEqual(expect.arrayContaining(['lavin-ops', 'lavin-sales']));
    const removed = await h.call(superAdmin, {
      method: 'DELETE',
      url: `/admin/group-mappings/${mappingId}`,
    });
    expect(removed.statusCode).toBe(204);
    await h.deliver(onRolesChanged(h.stack.directory), mappingId);
    expect(await h.realmRoles(h.seed.adUser.sub)).not.toContain('security_admin');
    await h.dropCache(mappingId);
    expect((await h.permissions(adUser))['admin.audit.read']).toBeUndefined();
    const again = (await post(superAdmin, ops)).json() as { request_id: string };
    const reject = await h.call(superAdmin, {
      method: 'POST',
      url: `/admin/group-mappings/requests/${again.request_id}/reject`,
    });
    expect(reject.json()).toMatchObject({ status: 'rejected' });
    expect((await approve(securityAdmin, again.request_id)).statusCode).toBe(404);
    const mapped = await h.auditRows('iam.group.map');
    expect(mapped.map((row) => row.changes['status'])).toEqual([
      'pending',
      'applied',
      'applied',
      'pending',
    ]);
    expect(mapped[0]?.changes['group_ref']).toBe('lavin-ops');
    for (const action of ['iam.group.approve', 'iam.group.unmap', 'iam.group.reject'])
      expect(await h.auditRows(action)).toHaveLength(1);
  }, 120_000);
});
