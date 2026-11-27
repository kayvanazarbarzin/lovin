import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { keycloakDirectory } from '../../../../../packages/http/src/index.ts';
import { knownIdentities, type Identity } from './repo.ts';
import { installIdentity, syncIdentity } from './service.ts';

type Directory = ReturnType<typeof keycloakDirectory>;
const person = z.object({
  id: z.string().min(1),
  username: z.string().min(1),
  enabled: z.boolean(),
  firstName: z.string().nullish(),
  lastName: z.string().nullish(),
  email: z.string().nullish(),
  federationLink: z.string().nullish(),
  serviceAccountClientId: z.string().nullish(),
  attributes: z.record(z.string(), z.array(z.string())).optional(),
});
const group = z.object({
  name: z.string(),
  path: z.string(),
  attributes: z.record(z.string(), z.array(z.string())).optional(),
});
const provider = z.object({
  id: z.string(),
  providerId: z.string(),
  config: z.object({ enabled: z.array(z.string()) }),
});

async function* pages<T>(read: (first: number) => Promise<unknown>, schema: z.ZodType<T>) {
  let first = 0;
  while (true) {
    const page = z.array(schema).parse(await read(first));
    yield* page;
    if (page.length < 100) return;
    first += page.length;
  }
}

function tenantOf(user: z.infer<typeof person>) {
  const values = user.attributes?.['tenant_id'];
  return values?.length === 1 ? values[0] : undefined;
}

async function identity(
  directory: Directory,
  user: z.infer<typeof person>,
  tenantId: string,
  observed: Date,
): Promise<Identity> {
  const groups: string[] = [];
  if (user.enabled) {
    for await (const membership of pages((first) => directory.groups(user.id, first), group)) {
      groups.push(membership.name, ...(membership.attributes?.['distinguishedName'] ?? []));
      if (membership.path !== '/' + membership.name) groups.push(membership.path);
    }
  }
  return {
    tenant_id: tenantId,
    keycloak_sub: user.id,
    username: user.username,
    display_name: [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username,
    email: user.email ?? null,
    locale: user.attributes?.['locale']?.[0] ?? null,
    source: user.federationLink ? 'ad' : 'local',
    directory_groups: groups,
    directory_active: user.enabled,
    identity_observed_at: observed,
    last_login_at: null,
  };
}

export async function installOrganization(pool: Pool, directory: Directory, tenantId: string) {
  const [user] = z.tuple([person]).parse(await directory.breakGlass());
  if (
    tenantOf(user) !== tenantId ||
    user.serviceAccountClientId ||
    user.federationLink ||
    user.username !== 'breakglass' ||
    !user.enabled
  )
    throw new Error('break-glass identity does not match this tenant');
  const roles = z.array(z.object({ name: z.string() })).parse(await directory.roles(user.id));
  if (!roles.some((role) => role.name === 'super_admin'))
    throw new Error('break-glass realm configuration missing');
  return installIdentity(pool, await identity(directory, user, tenantId, new Date()));
}

export async function syncOrganization(pool: Pool, directory: Directory, tenantId: string) {
  const known = await knownIdentities(pool, tenantId);
  const providers = z.array(provider).parse(await directory.providers());
  for (const ldap of providers.filter(
    (item) => item.providerId === 'ldap' && item.config.enabled.includes('true'),
  )) {
    const result = z
      .object({ failed: z.number(), ignored: z.boolean().optional() })
      .parse(await directory.syncUsers(ldap.id));
    if (result.failed > 0 || result.ignored) throw new Error('Keycloak directory sync incomplete');
  }
  await directory.clearUsers();
  const observed = new Date();
  const correlationId = randomUUID();
  let changed = 0;
  for await (const user of pages(directory.people, person)) {
    if (tenantOf(user) !== tenantId || user.serviceAccountClientId) continue;
    known.delete(user.id);
    const snapshot = await identity(directory, user, tenantId, observed);
    if (await syncIdentity(pool, snapshot, correlationId)) changed++;
  }
  // Offset pagination can shift during a sync. Confirm a missing subject before retiring it.
  for (const previous of known.values()) {
    const user = person.nullable().parse(await directory.person(previous.keycloak_sub));
    const snapshot =
      user && tenantOf(user) === tenantId && !user.serviceAccountClientId
        ? await identity(directory, user, tenantId, observed)
        : {
            ...previous,
            directory_active: false,
            directory_groups: [],
            last_login_at: null,
            identity_observed_at: observed,
          };
    if (await syncIdentity(pool, snapshot, correlationId)) changed++;
  }
  return changed;
}
