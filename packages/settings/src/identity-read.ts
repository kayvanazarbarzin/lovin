// Reads the active identity settings (T-345). All are global; unset values mean the defaults:
// no directory (Keycloak's own users only), admin OTP off, AD sync every hour.
import {
  durationMs,
  IDENTITY_ADMIN_OTP_KEY,
  IDENTITY_LDAP_KEY,
  IDENTITY_SYNC_INTERVAL_KEY,
  LDAP_BIND_PASSWORD_SECRET,
  ldapSettingSchema,
  SYNC_INTERVAL_DEFAULT,
  syncIntervalSchema,
  type LdapSetting,
} from './identity.ts';
import { NO_TENANT } from './integration-endpoints-read.ts';
import { readSecret, type Kek } from './secrets.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

export interface IdentitySettings {
  /** null while `identity.ldap` was never activated. */
  ldap: LdapSetting | null;
  adminOtp: boolean;
  syncIntervalMs: number;
}

export async function readIdentitySettings(db: Database): Promise<IdentitySettings> {
  const keys = [IDENTITY_LDAP_KEY, IDENTITY_ADMIN_OTP_KEY, IDENTITY_SYNC_INTERVAL_KEY];
  const values = await activeValues(db, NO_TENANT, 'prod', keys);
  const ldap = ldapSettingSchema.safeParse(values.get(IDENTITY_LDAP_KEY)?.value);
  const interval = syncIntervalSchema.safeParse(values.get(IDENTITY_SYNC_INTERVAL_KEY)?.value);
  return {
    ldap: ldap.success ? ldap.data : null,
    adminOtp: values.get(IDENTITY_ADMIN_OTP_KEY)?.value === true,
    syncIntervalMs: durationMs(interval.success ? interval.data : SYNC_INTERVAL_DEFAULT),
  };
}

/** The bind password of `tenantId` (the installation's tenant); null while it was never set. */
export function readLdapBindPassword(db: Database, kek: Kek, tenantId: string) {
  return readSecret(db, kek, { tenantId, name: LDAP_BIND_PASSWORD_SECRET });
}
