// Identity settings in Keycloak (T-345). `identity.ldap` is tested from Keycloak's network before a
// version is stored; an activated version of `identity.ldap` or `identity.admin_otp`
// (setting.changed.v1, after the second approver) is written through the Admin API as client
// lavin-admin-api. The realm import no longer owns these fields, so `stack:up` keeps them.
import type { EventHandler } from '@lavin/events';
import {
  IDENTITY_ADMIN_OTP_KEY,
  IDENTITY_LDAP_KEY,
  IDENTITY_LDAP_TEST,
  ldapSettingSchema,
  readIdentitySettings,
  readLdapBindPassword,
  type Kek,
} from '@lavin/settings';
import type { Pool } from 'pg';
import type { keycloakDirectory } from '../../../../../packages/http/src/index.ts';
import type { TestAction } from '../settings/index.ts';
import { SETTING_CHANGED_EVENT } from '../system/index.ts';

export type Directory = ReturnType<typeof keycloakDirectory>;

export interface IdentityDeps {
  pool: Pool;
  kek: Kek;
  directory: Directory;
  /** The installation's tenant: owner of the bind password and of every AD user. */
  tenantId: string;
}

export function identityTests(deps: Omit<IdentityDeps, 'tenantId'>): Record<string, TestAction> {
  const test: TestAction = async ({ value, tenantId }) => {
    const parsed = ldapSettingSchema.safeParse(value);
    if (!parsed.success) return { ok: false, reason: 'invalid_value' };
    // Switching the directory off needs no reachable server.
    if (!parsed.data.enabled) return { ok: true };
    const bindPassword = await readLdapBindPassword(deps.pool, deps.kek, tenantId);
    if (!bindPassword) return { ok: false, reason: 'secret_missing' };
    const { url, bind_dn: bindDn } = parsed.data;
    return deps.directory.testLdap({ url, bindDn, bindPassword });
  };
  return { [IDENTITY_LDAP_TEST]: test };
}

/** Writes the active values of `keys` to Keycloak; an unset `identity.ldap` changes nothing. */
export async function applyIdentity(deps: IdentityDeps, keys: readonly string[]) {
  const settings = await readIdentitySettings(deps.pool);
  if (keys.includes(IDENTITY_ADMIN_OTP_KEY))
    await deps.directory.bindBrowserFlow(settings.adminOtp);
  if (keys.includes(IDENTITY_LDAP_KEY) && settings.ldap) {
    const { ldap } = settings;
    await deps.directory.applyDirectory({
      enabled: ldap.enabled,
      url: ldap.url,
      bindDn: ldap.bind_dn,
      bindPassword: await readLdapBindPassword(deps.pool, deps.kek, deps.tenantId),
      usersDn: ldap.users_dn,
      groupsDn: ldap.groups_dn,
      tenantId: deps.tenantId,
    });
  }
}

export function onIdentityChanged(deps: IdentityDeps): EventHandler {
  return async (event) => {
    if (event.event_type !== SETTING_CHANGED_EVENT) return;
    const key = event.payload['key'];
    if (key === IDENTITY_LDAP_KEY || key === IDENTITY_ADMIN_OTP_KEY)
      await applyIdentity(deps, [key]);
  };
}
