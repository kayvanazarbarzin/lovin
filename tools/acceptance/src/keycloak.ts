// Test identities for the AT-12 run (T-333). The web BFF signs users in with the code flow; this
// throwaway stack has no browser, so the run adds a public test client with the password grant and
// the same `lavin-user` scope (tenant claim, aud lavin-api) — the API sees the same claims. The
// client and users exist only in the `lavin-offline` project, never in a real realm.
import { randomBytes } from 'node:crypto';
import { form, send } from './http.ts';

const KEYCLOAK = 'http://keycloak:8080';
export const TEST_CLIENT = 'lavin-acceptance';

export async function adminToken(user: string, password: string) {
  const answer = await send<{ access_token?: string }>(
    `${KEYCLOAK}/realms/master/protocol/openid-connect/token`,
    form({ grant_type: 'password', client_id: 'admin-cli', username: user, password }),
  );
  if (!answer.body.access_token) throw new Error(`Keycloak admin login: ${answer.status}`);
  return answer.body.access_token;
}

const json = (token: string, method: string, body?: unknown): RequestInit => ({
  method,
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

export async function ensureTestClient(admin: string) {
  const found = await send<unknown[]>(
    `${KEYCLOAK}/admin/realms/lavin/clients?clientId=${TEST_CLIENT}`,
    json(admin, 'GET'),
  );
  if (Array.isArray(found.body) && found.body.length > 0) return;
  const created = await send(
    `${KEYCLOAK}/admin/realms/lavin/clients`,
    json(admin, 'POST', {
      clientId: TEST_CLIENT,
      name: 'AT-12 acceptance (test stack only)',
      publicClient: true,
      standardFlowEnabled: false,
      directAccessGrantsEnabled: true,
      defaultClientScopes: ['basic', 'profile', 'email', 'roles', 'lavin-user'],
    }),
  );
  if (created.status !== 201) throw new Error(`test client: ${created.status}`);
}

export interface RealmUser {
  subject: string;
  username: string;
  password: string;
}

export async function createUser(
  admin: string,
  input: { username: string; tenant: string; password?: string },
) {
  const password = input.password ?? `${randomBytes(18).toString('base64url')}Aa1!`;
  const created = await send(
    `${KEYCLOAK}/admin/realms/lavin/users`,
    json(admin, 'POST', {
      username: input.username,
      email: `${input.username}@lavin.test`,
      emailVerified: true,
      enabled: true,
      firstName: input.username,
      lastName: 'AT12',
      attributes: { tenant_id: [input.tenant] },
      credentials: [{ type: 'password', value: password, temporary: false }],
    }),
  );
  if (created.status !== 201) throw new Error(`realm user ${input.username}: ${created.status}`);
  const users = await send<{ id: string }[]>(
    `${KEYCLOAK}/admin/realms/lavin/users?username=${input.username}&exact=true`,
    json(admin, 'GET'),
  );
  const subject = users.body[0]?.id;
  if (!subject) throw new Error(`realm user ${input.username} not found`);
  return { subject, username: input.username, password } satisfies RealmUser;
}

export async function userToken(user: RealmUser) {
  const answer = await send<{ access_token?: string }>(
    `${KEYCLOAK}/realms/lavin/protocol/openid-connect/token`,
    form({
      grant_type: 'password',
      client_id: TEST_CLIENT,
      username: user.username,
      password: user.password,
      scope: 'openid',
    }),
  );
  if (!answer.body.access_token) throw new Error(`token for ${user.username}: ${answer.status}`);
  return answer.body.access_token;
}
