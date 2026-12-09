// Identity settings applied to realm `lavin` (T-345): the AD user-storage component and its mappers,
// the LDAP connection and bind test, and the browser flow binding (admin OTP). These are owned here;
// the realm import (infra/keycloak/realm, keycloak-config-cli) no longer writes them.
/** Authenticated Admin API request; renews the token once on 401. */
export type AdminRequest = (
  path: string,
  init?: { method?: string; body?: unknown },
) => Promise<Response>;

const COMPONENT_NAME = 'active-directory';
const PROVIDER_TYPE = 'org.keycloak.storage.UserStorageProvider';
const MAPPER_TYPE = 'org.keycloak.storage.ldap.mappers.LDAPStorageMapper';
const BROWSER_FLOWS = { off: 'lavin-browser', on: 'lavin-browser-admin-otp' } as const;

export interface DirectorySpec {
  enabled: boolean;
  url: string;
  bindDn: string;
  /** null keeps the password Keycloak already stores (an existing component only). */
  bindPassword: string | null;
  usersDn: string;
  groupsDn: string;
  /** Every AD user belongs to the installation's tenant (one organisation today). */
  tenantId: string;
}

export type LdapCheck =
  { ok: true } | { ok: false; reason: 'ldap_unreachable' | 'ldap_bind_failed' };

type Config = Record<string, string[]>;
interface Component {
  id: string;
  name: string;
  providerId: string;
  parentId: string;
  config: Config;
}
interface MapperSpec {
  name: string;
  providerId: string;
  config: Record<string, string>;
}

// Fixed AD settings (formerly in the realm file): read-only import, disabled accounts skipped.
const PROVIDER_CONFIG: Record<string, string> = {
  priority: '0',
  vendor: 'ad',
  startTls: 'false',
  useTruststoreSpi: 'always',
  connectionPooling: 'true',
  connectionTimeout: '5000',
  readTimeout: '10000',
  authType: 'simple',
  editMode: 'READ_ONLY',
  usernameLDAPAttribute: 'sAMAccountName',
  rdnLDAPAttribute: 'cn',
  uuidLDAPAttribute: 'objectGUID',
  userObjectClasses: 'person, organizationalPerson, user',
  searchScope: '2',
  customUserSearchFilter: '(!(userAccountControl:1.2.840.113556.1.4.803:=2))',
  pagination: 'true',
  importEnabled: 'true',
  syncRegistrations: 'false',
  trustEmail: 'true',
  batchSizeForSync: '1000',
  fullSyncPeriod: '86400',
  changedSyncPeriod: '900',
  cachePolicy: 'DEFAULT',
  allowKerberosAuthentication: 'false',
  useKerberosForPasswordAuthentication: 'false',
  validatePasswordPolicy: 'false',
};

function attribute(
  name: string,
  ldap: string,
  model: string,
  flags: { alwaysRead: boolean; mandatory?: boolean },
): MapperSpec {
  return {
    name,
    providerId: 'user-attribute-ldap-mapper',
    config: {
      'ldap.attribute': ldap,
      'user.model.attribute': model,
      'read.only': 'true',
      'always.read.value.from.ldap': String(flags.alwaysRead),
      'is.mandatory.in.ldap': String(flags.mandatory ?? false),
    },
  };
}

function mappers(spec: DirectorySpec): MapperSpec[] {
  return [
    attribute('username', 'sAMAccountName', 'username', { alwaysRead: false, mandatory: true }),
    attribute('first name', 'givenName', 'firstName', { alwaysRead: true }),
    attribute('last name', 'sn', 'lastName', { alwaysRead: true }),
    attribute('email', 'mail', 'email', { alwaysRead: false }),
    {
      name: 'MSAD account controls',
      providerId: 'msad-user-account-control-mapper',
      config: { 'ldap.password.policy.hints.enabled': 'false' },
    },
    {
      name: 'tenant_id',
      providerId: 'hardcoded-attribute-mapper',
      config: { 'user.model.attribute': 'tenant_id', 'attribute.value': spec.tenantId },
    },
    { name: 'groups', providerId: 'group-ldap-mapper', config: groupConfig(spec.groupsDn) },
  ];
}

// Only AD groups named lavin-* become Keycloak groups (mapped to roles in auth.group_role_mapping).
function groupConfig(groupsDn: string): Record<string, string> {
  return {
    'groups.dn': groupsDn,
    'groups.ldap.filter': '(cn=lavin-*)',
    'group.name.ldap.attribute': 'cn',
    'mapped.group.attributes': 'distinguishedName',
    'group.object.classes': 'group',
    'preserve.group.inheritance': 'false',
    'ignore.missing.groups': 'true',
    'membership.ldap.attribute': 'member',
    'membership.attribute.type': 'DN',
    'membership.user.ldap.attribute': 'sAMAccountName',
    mode: 'READ_ONLY',
    'user.roles.retrieve.strategy': 'LOAD_GROUPS_BY_MEMBER_ATTRIBUTE_RECURSIVELY',
    'memberof.ldap.attribute': 'memberOf',
    'drop.non.existing.groups.during.sync': 'false',
    'groups.path': '/',
  };
}

function toConfig(values: Record<string, string>): Config {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, [value]]));
}

async function send(
  request: AdminRequest,
  path: string,
  init: { method: string; body?: unknown },
  expected: number,
) {
  const response = await request(path, init);
  if (response.status !== expected)
    throw new Error(`Keycloak identity request failed (HTTP ${response.status})`);
  return response;
}

async function read<T>(request: AdminRequest, path: string): Promise<T> {
  return (await (await send(request, path, { method: 'GET' }, 200)).json()) as T;
}

type LdapInput = { url: string; bindDn: string; bindPassword: string };

/** One Keycloak LDAP check from Keycloak's network; false when the directory refused it. */
async function ldapCheck(request: AdminRequest, action: string, input: LdapInput) {
  const body = {
    action,
    connectionUrl: input.url,
    bindDn: input.bindDn,
    bindCredential: input.bindPassword,
    useTruststoreSpi: PROVIDER_CONFIG['useTruststoreSpi'],
    connectionTimeout: PROVIDER_CONFIG['connectionTimeout'],
    startTls: 'false',
    authType: 'simple',
  };
  const response = await request('/testLDAPConnection', { method: 'POST', body });
  if (response.status === 204) return true;
  if (response.status === 400) return false;
  throw new Error(`Keycloak LDAP test failed (HTTP ${response.status})`);
}

async function testLdap(request: AdminRequest, input: LdapInput): Promise<LdapCheck> {
  if (!(await ldapCheck(request, 'testConnection', input)))
    return { ok: false, reason: 'ldap_unreachable' };
  if (!(await ldapCheck(request, 'testAuthentication', input)))
    return { ok: false, reason: 'ldap_bind_failed' };
  return { ok: true };
}

/** Mappers this adapter does not define (Keycloak's defaults, e.g. "full name") are removed. */
async function upsertMappers(request: AdminRequest, parentId: string, spec: DirectorySpec) {
  const wanted = mappers(spec);
  type Named = { name: string; providerId: string };
  const same = (a: Named, b: Named) => a.name === b.name && a.providerId === b.providerId;
  const current = await read<Component[]>(
    request,
    `/components?parent=${parentId}&type=${MAPPER_TYPE}`,
  );
  for (const mapper of current.filter((c) => !wanted.some((w) => same(w, c))))
    await send(request, `/components/${mapper.id}`, { method: 'DELETE' }, 204);
  for (const mapper of wanted) {
    const found = current.find((c) => same(c, mapper));
    const config = toConfig(mapper.config);
    if (found) {
      const body = { ...found, config: { ...found.config, ...config } };
      await send(request, `/components/${found.id}`, { method: 'PUT', body }, 204);
    } else {
      const body = { ...mapper, config, providerType: MAPPER_TYPE, parentId };
      await send(request, '/components', { method: 'POST', body }, 201);
    }
  }
}

/** Creates or updates the AD provider and its mappers; returns the component id. */
async function applyDirectory(request: AdminRequest, spec: DirectorySpec): Promise<string> {
  const query = `/components?name=${COMPONENT_NAME}&type=${PROVIDER_TYPE}`;
  const existing = (await read<Component[]>(request, query))[0];
  if (!existing && spec.bindPassword === null) throw new Error('LDAP bind password not set');
  const config = toConfig({
    ...PROVIDER_CONFIG,
    enabled: String(spec.enabled),
    connectionUrl: spec.url,
    bindDn: spec.bindDn,
    // Keycloak's masked value: keep the stored credential.
    bindCredential: spec.bindPassword ?? '**********',
    usersDn: spec.usersDn,
  });
  const component = { name: COMPONENT_NAME, providerId: 'ldap', providerType: PROVIDER_TYPE };
  let id = existing?.id;
  if (existing) {
    // Keeps Keycloak's own keys (e.g. lastSync); every key this adapter owns is replaced.
    const body = { ...existing, ...component, config: { ...existing.config, ...config } };
    await send(request, `/components/${existing.id}`, { method: 'PUT', body }, 204);
  } else {
    const realm = await read<{ id: string }>(request, '');
    const body = { ...component, parentId: realm.id, config };
    const created = await send(request, '/components', { method: 'POST', body }, 201);
    id = created.headers.get('location')?.split('/').pop();
  }
  if (!id) throw new Error('Keycloak did not return the directory component id');
  await upsertMappers(request, id, spec);
  return id;
}

export function identityOperations(request: AdminRequest) {
  return {
    testLdap: (input: LdapInput) => testLdap(request, input),
    applyDirectory: (spec: DirectorySpec) => applyDirectory(request, spec),
    /** Admin OTP on: lavin-browser-admin-otp; off: lavin-browser (both in the realm file). */
    bindBrowserFlow: async (adminOtp: boolean) => {
      const browserFlow = adminOtp ? BROWSER_FLOWS.on : BROWSER_FLOWS.off;
      await send(request, '', { method: 'PUT', body: { browserFlow } }, 204);
    },
    browserFlow: async () =>
      (await read<{ browserFlow?: string }>(request, '')).browserFlow ?? null,
  };
}
