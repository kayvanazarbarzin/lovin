// Minimal Keycloak admin REST client for the realm tests (realm `lavin`, master admin login).

export interface AdminApi {
  get<T>(path: string): Promise<T>;
  send(method: 'POST' | 'PUT' | 'DELETE', path: string, body: unknown): Promise<Response>;
}

export interface LocalUser {
  username: string;
  password: string;
  tenantId: string;
  realmRoles?: string[];
}

export function adminApi(keycloakUrl: string, adminPassword: string): AdminApi {
  const realmUrl = `${keycloakUrl}/admin/realms/lavin`;
  // Master tokens live 60 s, so take a fresh one per call.
  const authorization = async (): Promise<string> => {
    const response = await fetch(`${keycloakUrl}/realms/master/protocol/openid-connect/token`, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'password',
        client_id: 'admin-cli',
        username: 'admin',
        password: adminPassword,
      }),
    });
    const body = (await response.json()) as { access_token: string };
    return `Bearer ${body.access_token}`;
  };
  return {
    async get<T>(path: string): Promise<T> {
      const response = await fetch(`${realmUrl}${path}`, {
        headers: { authorization: await authorization() },
      });
      if (!response.ok) throw new Error(`GET ${path}: ${response.status}`);
      return (await response.json()) as T;
    },
    async send(method, path, body) {
      return fetch(`${realmUrl}${path}`, {
        method,
        headers: { authorization: await authorization(), 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    },
  };
}

/** Creates a Keycloak-local user (not from AD) and returns its id. */
export async function createLocalUser(api: AdminApi, user: LocalUser): Promise<string> {
  const response = await api.send('POST', '/users', {
    username: user.username,
    enabled: true,
    attributes: { tenant_id: [user.tenantId] },
    credentials: [{ type: 'password', value: user.password, temporary: false }],
  });
  if (response.status !== 201) throw new Error(`create user: ${response.status}`);
  const id = response.headers.get('location')?.split('/').pop() ?? '';
  for (const name of user.realmRoles ?? []) {
    const role = await api.get<{ id: string; name: string }>(`/roles/${name}`);
    const mapped = await api.send('POST', `/users/${id}/role-mappings/realm`, [role]);
    if (!mapped.ok) throw new Error(`map role ${name}: ${mapped.status}`);
  }
  return id;
}

export async function userId(api: AdminApi, username: string): Promise<string> {
  const users = await api.get<{ id: string }[]>(`/users?exact=true&username=${username}`);
  const id = users[0]?.id;
  if (!id) throw new Error(`user ${username} not found`);
  return id;
}
