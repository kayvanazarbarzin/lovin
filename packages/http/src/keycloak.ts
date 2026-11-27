// Operator-only adapter for the existing local Keycloak Admin API. The runtime API has no admin client.
export function keycloakDirectory(config: { port: number; username: string; password: string }) {
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535)
    throw new Error('invalid Keycloak port');
  const admin = adminClient(`http://127.0.0.1:${config.port}`, config);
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
  };
}

/** Admin API caller for realm `lavin`; renews the operator token once on 401. */
function adminClient(origin: string, credentials: { username: string; password: string }) {
  let token: string | undefined;
  return async function admin(path: string, method = 'GET', allowMissing = false) {
    const url = origin + '/admin/realms/lavin' + path;
    for (let attempt = 0; attempt < 2; attempt++) {
      token ??= await masterToken(origin, credentials);
      const response = await fetch(url, {
        method,
        headers: { authorization: 'Bearer ' + token },
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 401) {
        token = undefined;
        continue;
      }
      if (allowMissing && response.status === 404) return null;
      if (!response.ok)
        throw new Error(`Keycloak directory request failed (HTTP ${response.status})`);
      return (response.status === 204 ? null : response.json()) as Promise<unknown>;
    }
    throw new Error('Keycloak directory authentication failed');
  };
}

async function masterToken(origin: string, config: { username: string; password: string }) {
  const response = await fetch(origin + '/realms/master/protocol/openid-connect/token', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({
      client_id: 'admin-cli',
      grant_type: 'password',
      username: config.username,
      password: config.password,
    }),
  });
  if (!response.ok) throw new Error(`Keycloak operator login failed (HTTP ${response.status})`);
  const body = (await response.json()) as { access_token?: unknown };
  if (typeof body.access_token !== 'string') throw new Error('missing Keycloak operator token');
  return body.access_token;
}
