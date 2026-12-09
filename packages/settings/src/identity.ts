// Identity settings (T-345): the AD/LDAP connection Keycloak uses, the admin OTP switch and the AD
// sync interval. The API applies an activated value to Keycloak through its Admin API; the realm
// import (keycloak-config-cli) no longer owns these fields. The bind password never sits in the
// setting: it is the write-only secret `identity.ldap_bind_password` (PUT /admin/secrets/{name}).
import { z } from 'zod';
import type { SettingDefinition } from './definition.ts';

export const IDENTITY_LDAP_KEY = 'identity.ldap';
export const IDENTITY_ADMIN_OTP_KEY = 'identity.admin_otp';
export const IDENTITY_SYNC_INTERVAL_KEY = 'identity.sync_interval';
export const IDENTITY_LDAP_TEST = 'identity.ldap_test';
export const LDAP_BIND_PASSWORD_SECRET = 'identity.ldap_bind_password';
export const SYNC_INTERVAL_DEFAULT = 'PT1H';

const ISO_DURATION = /^P(?=\d|T\d)(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;

/** Milliseconds of an ISO-8601 duration of days, hours, minutes and seconds; NaN otherwise. */
export function durationMs(duration: string): number {
  const match = ISO_DURATION.exec(duration);
  if (!match) return Number.NaN;
  const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0));
  return ((((days ?? 0) * 24 + (hours ?? 0)) * 60 + (minutes ?? 0)) * 60 + (seconds ?? 0)) * 1000;
}

const distinguishedName = z
  .string()
  .trim()
  .min(3)
  .max(500)
  .regex(/^[A-Za-z][A-Za-z0-9-]*=.+$/, 'distinguished name expected (e.g. CN=Users,DC=corp)');

export const ldapSettingSchema = z.strictObject({
  enabled: z.boolean(),
  /** ldaps:// in production; credentials never ride in the URL. */
  url: z
    .url({ protocol: /^ldaps?$/ })
    .max(500)
    .refine((value) => {
      const url = new URL(value);
      return !url.username && !url.password && ['', '/'].includes(url.pathname);
    }, 'ldap(s)://host:port only'),
  bind_dn: distinguishedName,
  users_dn: distinguishedName,
  groups_dn: distinguishedName,
});
export type LdapSetting = z.infer<typeof ldapSettingSchema>;

export const syncIntervalSchema = z
  .string()
  .regex(ISO_DURATION, 'ISO 8601 duration expected')
  .refine((value) => {
    const ms = durationMs(value);
    return ms >= 5 * 60_000 && ms <= 7 * 24 * 3_600_000;
  }, 'between 5 minutes (PT5M) and 7 days (P7D)');

const shared = { scope: 'global', requiresRestart: false } as const;

export const IDENTITY_DEFINITIONS: readonly SettingDefinition[] = [
  {
    // Critical: a wrong directory locks people out or lets another server answer logins.
    key: IDENTITY_LDAP_KEY,
    valueType: 'json',
    ...shared,
    sensitivity: 'critical',
    requiredPermission: 'admin.integrations.manage',
    testAction: IDENTITY_LDAP_TEST,
    labelFa: 'اتصال به Active Directory (LDAP)',
  },
  {
    // Critical and IAM-only: it decides whether admins must present OTP at login.
    key: IDENTITY_ADMIN_OTP_KEY,
    valueType: 'bool',
    ...shared,
    sensitivity: 'critical',
    requiredPermission: 'iam.role.manage',
    defaultValue: false,
    labelFa: 'رمز یک‌بارمصرف (OTP) برای مدیران اجباری باشد',
  },
  {
    key: IDENTITY_SYNC_INTERVAL_KEY,
    valueType: 'duration',
    ...shared,
    sensitivity: 'normal',
    requiredPermission: 'admin.integrations.manage',
    defaultValue: SYNC_INTERVAL_DEFAULT,
    labelFa: 'فاصلهٔ همگام‌سازی کاربران و گروه‌های AD',
  },
];

export const IDENTITY_SCHEMAS: Record<string, z.ZodType> = {
  [IDENTITY_LDAP_KEY]: ldapSettingSchema,
  [IDENTITY_SYNC_INTERVAL_KEY]: syncIntervalSchema,
};
