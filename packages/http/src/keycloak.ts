// Keycloak Admin API adapter for realm `lavin`. Two callers: the operator CLI (`pnpm org:*`, master
// admin on the local port) and, since T-345, the API admin routes and the worker AD sync as the
// confidential client lavin-admin-api (service account, owner-approved realm-management roles);
// since T-347 also local accounts, sessions and the realm mail server; since T-545 plugin clients;
// since T-563 the sign-in events of the break-glass account (realm-management view-events).
import { clientOperations } from './keycloak-clients.ts';
import { identityOperations, type AdminRequest } from './keycloak-identity.ts';
import { roleOperations } from './keycloak-roles.ts';
import { userOperations } from './keycloak-users.ts';

export interface OperatorLogin {
  port: number;
  username: string;
  password: string;
}

/** lavin-admin-api: `url` is the Keycloak base URL the caller reaches (e.g. http://keycloak:8080). */
export interface ServiceLogin {
  url: string;
  clientId: string;
  clientSecret: string;
}

/** Keycloak's page size for `signInEvents`. */
export const SIGN_IN_PAGE = 100;

export function keycloakDirectory(login: OperatorLogin | ServiceLogin) {
  const request = adminRequest(login);
  async function admin(path: string, method = 'GET', allowMissing = false) {
    const response = await request(path, { method });
    if (allowMissing && response.status === 404) return null;
    if (!response.ok)
      throw new Error(`Keycloak directory request failed (HTTP ${response.status})`);
    return (response.status === 204 ? null : response.json()) as Promise<unknown>;
  }
  const user = (id: string) => '/users/' + encodeURIComponent(id);
  return {
    breakGlass: () => admin('/users?username=breakglass&exact=true&briefRepresentation=false'),
    roles: (id: string) => admin(user(id) + '/role-mappings/realm'),
    person: (id: string) => admin(user(id), 'GET', true),
    people: (first: number) => admin(`/users?briefRepresentation=false&first=${first}&max=100`),
    groups: (id: string, first: number) =>
      admin(user(id) + `/groups?briefRepresentation=false&first=${first}&max=100`),
    providers: () =>
      admin('/components?name=active-directory&type=org.keycloak.storage.UserStorageProvider'),
    syncUsers: (id: string) =>
      admin('/user-storage/' + encodeURIComponent(id) + '/sync?action=triggerFullSync', 'POST'),
    clearUsers: () => admin('/clear-user-cache', 'POST'),
    /** Sign-ins and failed sign-ins of one user since `dateFrom` (yyyy-MM-dd), newest first (T-563). */
    signInEvents: (userId: string, dateFrom: string, first: number) =>
      admin(
        '/events?type=LOGIN&type=LOGIN_ERROR' +
          `&user=${encodeURIComponent(userId)}&dateFrom=${encodeURIComponent(dateFrom)}` +
          `&first=${first}&max=${SIGN_IN_PAGE}`,
      ),
    ...identityOperations(request),
    ...clientOperations(request),
    ...roleOperations(request),
    ...userOperations(request),
  };
}

function adminRequest(login: OperatorLogin | ServiceLogin): AdminRequest {
  const origin = 'url' in login ? baseUrl(login.url) : localOrigin(login.port);
  const signIn = () => ('url' in login ? serviceToken(origin, login) : masterToken(origin, login));
  let token: string | undefined;
  return async (path, init = {}) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      token ??= await signIn();
      const response = await fetch(origin + '/admin/realms/lavin' + path, {
        method: init.method ?? 'GET',
        headers: {
          authorization: 'Bearer ' + token,
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status !== 401) return response;
      token = undefined;
    }
    throw new Error('Keycloak directory authentication failed');
  };
}

function localOrigin(port: number) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid Keycloak port');
  return `http://127.0.0.1:${port}`;
}

function baseUrl(url: string) {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('invalid Keycloak URL');
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

async function serviceToken(origin: string, login: ServiceLogin) {
  return fetchToken(origin + '/realms/lavin/protocol/openid-connect/token', {
    grant_type: 'client_credentials',
    client_id: login.clientId,
    client_secret: login.clientSecret,
  });
}

async function masterToken(origin: string, login: OperatorLogin) {
  return fetchToken(origin + '/realms/master/protocol/openid-connect/token', {
    client_id: 'admin-cli',
    grant_type: 'password',
    username: login.username,
    password: login.password,
  });
}

async function fetchToken(url: string, fields: Record<string, string>) {
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams(fields),
  });
  if (!response.ok) throw new Error(`Keycloak admin login failed (HTTP ${response.status})`);
  const body = (await response.json()) as { access_token?: unknown };
  if (typeof body.access_token !== 'string') throw new Error('missing Keycloak admin token');
  return body.access_token;
}
