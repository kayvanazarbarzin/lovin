// Least-privilege Corteza service account for the adapter (docs/poc/corteza.md condition 1). Run
// once with an administrator token. Corteza's default `authenticated` role may read every
// namespace, so the service role denies reads on all namespaces (wildcard) and allows its own
// namespace explicitly: Corteza prefers the more specific resource, and deny wins on a tie.
import { CortezaError, type CortezaClient } from './corteza.ts';

export const SERVICE_ROLE = 'lavin-crm-service';
export const SERVICE_USER = 'lavin_crm_service';
export const SERVICE_CLIENT = 'lavin-crm-adapter';

type Access = 'allow' | 'deny';
const COMPOSE = 'corteza::compose:';
const rules = (resource: string, operations: string[], access: Access) =>
  operations.map((operation) => ({ resource: COMPOSE + resource, operation, access }));

export function serviceRules(namespaceId: string) {
  if (!/^\d+$/.test(namespaceId)) throw new Error('namespace id must be numeric');
  const ns = namespaceId;
  return [
    ...rules('namespace/*', ['read', 'export', 'modules.export', 'modules.search'], 'deny'),
    ...rules('namespace/*', ['pages.search', 'charts.search', 'charts.export'], 'deny'),
    ...rules('module/*/*', ['read', 'records.search'], 'deny'),
    ...rules('module-field/*/*/*', ['record.value.read'], 'deny'),
    ...rules('record/*/*/*', ['read'], 'deny'),
    ...rules('page/*/*', ['read'], 'deny'),
    ...rules('chart/*/*', ['read'], 'deny'),
    ...rules(`namespace/${ns}`, ['read', 'modules.search'], 'allow'),
    ...rules(`module/${ns}/*`, ['read', 'records.search', 'record.create'], 'allow'),
    ...rules(`module-field/${ns}/*/*`, ['record.value.read', 'record.value.update'], 'allow'),
    ...rules(`record/${ns}/*/*`, ['read', 'update', 'delete', 'undelete'], 'allow'),
  ];
}

interface Listed<T> {
  set: (T & { handle?: string })[];
}

/** Corteza ignores some list filters (roles: `handle`), so the handle is matched here, exactly. */
async function findOrCreate<T>(
  handle: string,
  find: () => Promise<Listed<T>>,
  create: () => Promise<T>,
): Promise<T> {
  return (await find()).set.find((item) => item.handle === handle) ?? (await create());
}

function serviceRole(admin: CortezaClient) {
  return findOrCreate(
    SERVICE_ROLE,
    () => admin.request<Listed<{ roleID: string }>>('GET', `/system/roles/?query=${SERVICE_ROLE}`),
    () =>
      admin.request('POST', '/system/roles/', { name: 'Lavin CRM service', handle: SERVICE_ROLE }),
  );
}

function serviceUser(admin: CortezaClient) {
  return findOrCreate(
    SERVICE_USER,
    () =>
      admin.request<Listed<{ userID: string }>>(
        'GET',
        `/system/users/?handle=${SERVICE_USER}&kind=bot`,
      ),
    () =>
      admin.request('POST', '/system/users/', {
        email: `${SERVICE_USER}@lavin.invalid`,
        handle: SERVICE_USER,
        name: 'Lavin CRM service',
        kind: 'bot',
      }),
  );
}

/** An auth client with the client_credentials grant that impersonates the service user. */
function serviceClient(admin: CortezaClient, userId: string) {
  return findOrCreate(
    SERVICE_CLIENT,
    () =>
      admin.request<Listed<{ authClientID: string }>>(
        'GET',
        `/system/auth/clients/?handle=${SERVICE_CLIENT}`,
      ),
    () =>
      admin.request('POST', '/system/auth/clients/', {
        handle: SERVICE_CLIENT,
        meta: { name: 'Lavin CRM adapter' },
        validGrant: 'client_credentials',
        enabled: true,
        trusted: true,
        scope: 'profile api',
        security: { impersonateUser: userId },
      }),
  );
}

/** Idempotent: re-running keeps the same role, user and client and re-applies the rules. */
export async function provisionServiceAccount(admin: CortezaClient, namespaceSlug: string) {
  const namespace = (await admin.namespaces(namespaceSlug)).set[0];
  if (!namespace) throw new Error(`Corteza namespace ${namespaceSlug} missing`);
  const role = await serviceRole(admin);
  const user = await serviceUser(admin);
  await admin
    .request('POST', `/system/roles/${role.roleID}/member/${user.userID}`)
    .catch((error: unknown) => {
      if (!(error instanceof CortezaError && /not unique/i.test(error.message))) throw error;
    }); // "not unique" = already a member
  await admin.request('PATCH', `/compose/permissions/${role.roleID}/rules`, {
    rules: serviceRules(namespace.namespaceID),
  });
  const client = await serviceClient(admin, user.userID);
  const secret = await admin.request<string>(
    'GET',
    `/system/auth/clients/${client.authClientID}/secret`,
  );
  return { clientId: client.authClientID, secret };
}
