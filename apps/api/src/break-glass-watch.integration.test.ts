// @integration — T-563 on the production realm (Keycloak + test AD) and a migrated database: the
// break-glass account's sign-ins and failed sign-ins become one audit row each, read through
// lavin-admin-api (view-events); another user's sign-ins record nothing, and without view-events
// the run fails and records nothing; the alert gauge counts the recorded rows.
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { parseMatrix, seedMatrix } from '@lavin/authz';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  withClient,
  type LavinDatabase,
} from '@lavin/test-kit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keycloakDirectory } from '../../../packages/http/src/index.ts';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { adminApi } from '../../../tools/keycloak-realm/src/admin-api.ts';
import { browserLogin } from '../../../tools/keycloak-realm/src/browser-login.ts';
import { startRealmStack, type RealmStack } from '../../../tools/keycloak-realm/src/stack.ts';
import { recentBreakGlassSignIns, watchBreakGlass } from './modules/iam/index.ts';
import { installOrganization } from './modules/orgs/index.ts';

disableRyukOnWindows();
let stack: RealmStack;
let database: LavinDatabase;
let pool: pg.Pool;
let tenant: string;

beforeAll(async () => {
  await Promise.all([
    startRealmStack().then((value) => {
      stack = value;
    }),
    startLavinDatabase().then((value) => {
      database = value;
    }),
  ]);
  tenant = stack.secrets.tenantId;
  const matrix = parseMatrix(
    await readFile(resolve(MIGRATIONS_DIR, '../../docs/security/permission-matrix.csv'), 'utf8'),
  );
  await withClient(database.migrator, async (tx) => {
    await migrate(tx, MIGRATIONS_DIR);
    await seedMatrix(tx, matrix);
  });
  pool = new pg.Pool(database.app);
  await installOrganization(pool, stack.directory, tenant);
}, 900_000);

afterAll(async () => {
  await pool?.end();
  await Promise.all([stack?.stop(), database?.container.stop()]);
}, 120_000);

function signIn(username: string, password: string) {
  return browserLogin(
    {
      issuer: stack.keycloakUrl + '/realms/lavin',
      clientId: 'lavin-web',
      clientSecret: stack.secrets.webClientSecret,
      redirectUri: 'http://localhost:3000/auth/callback',
    },
    { username, password },
  );
}

/** Takes realm-management view-events from lavin-admin-api (`DELETE`) or gives it back (`POST`). */
async function viewEvents(method: 'DELETE' | 'POST') {
  const api = adminApi(stack.keycloakUrl, stack.secrets.adminPassword);
  const [client] = await api.get<{ id: string }[]>('/clients?clientId=lavin-admin-api');
  const [realm] = await api.get<{ id: string }[]>('/clients?clientId=realm-management');
  const account = await api.get<{ id: string }>(`/clients/${client?.id}/service-account-user`);
  const role = await api.get<unknown>(`/clients/${realm?.id}/roles/view-events`);
  const mapping = `/users/${account.id}/role-mappings/clients/${realm?.id}`;
  expect((await api.send(method, mapping, [role])).status).toBe(204);
}

async function recorded() {
  const { rows } = await pool.query<{
    outcome: string;
    entity_id: string;
    actor_type: string;
    changes: Record<string, unknown>;
  }>(
    `SELECT outcome, entity_id, actor_type, changes FROM logs.audit_event
      WHERE tenant_id = $1 AND action = 'auth.break_glass.sign_in' ORDER BY seq`,
    [tenant],
  );
  return rows;
}

describe('break-glass sign-in watch (T-563)', () => {
  it('fails and records nothing while lavin-admin-api lacks view-events', async () => {
    expect((await signIn('breakglass', stack.secrets.breakGlassPassword)).kind).toBe('tokens');
    await viewEvents('DELETE');
    // A new client signs in again, so its token no longer carries the role.
    const withoutRole = keycloakDirectory({
      url: stack.keycloakUrl,
      clientId: 'lavin-admin-api',
      clientSecret: stack.secrets.adminApiClientSecret,
    });
    const run = watchBreakGlass({ pool, directory: withoutRole, tenantId: tenant });
    await expect(run).rejects.toThrow(/HTTP 403/);
    expect(await recorded()).toEqual([]);
    await viewEvents('POST');
  });

  it('records each sign-in and failed sign-in of the account once, nobody else’s', async () => {
    expect((await signIn('breakglass', 'not-the-password')).kind).toBe('failed');
    expect((await signIn('ad.sales1', stack.secrets.adUserPassword)).kind).toBe('tokens');
    const deps = { pool, directory: stack.directory, tenantId: tenant };
    expect(await watchBreakGlass(deps)).toBe(2);
    const rows = await recorded();
    expect(rows.map((row) => [row.outcome, row.changes['event_type']])).toEqual([
      ['success', 'login'],
      ['error', 'login_error'],
    ]);
    for (const row of rows) {
      expect(row.actor_type).toBe('system');
      expect(row.changes['client_id']).toBe('lavin-web');
      expect(isIP(String(row.changes['sign_in_ip']))).not.toBe(0);
    }
    expect(rows[1]?.changes['keycloak_error']).toBe('invalid_user_credentials');
    expect(await watchBreakGlass(deps)).toBe(0);
    expect(await recorded()).toHaveLength(2);
    expect(await recentBreakGlassSignIns(pool, tenant)).toEqual({ success: 1, error: 1 });
  });

  it('records a later sign-in in the next run', async () => {
    expect((await signIn('breakglass', stack.secrets.breakGlassPassword)).kind).toBe('tokens');
    const deps = { pool, directory: stack.directory, tenantId: tenant };
    expect(await watchBreakGlass(deps)).toBe(1);
    expect(await recentBreakGlassSignIns(pool, tenant)).toEqual({ success: 2, error: 1 });
  });
});
