// Contract of the local-account routes under /admin/users (T-347). Owner decision 2026-12-10: a
// password is either a temporary one the admin types (write-only; changed at first sign-in) or a
// link Keycloak e-mails through the notification mail account.
import { normalizePersian } from '@lavin/i18n';
import { z } from 'zod';

const name = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .transform((value) => normalizePersian(value));

/** Never stored, logged or returned; the realm policy (length ≥ 12, …) is checked by Keycloak. */
export const passwordInput = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('temporary'), value: z.string().min(12).max(128) }),
  z.strictObject({ method: z.literal('email') }),
]);
export type PasswordInput = z.infer<typeof passwordInput>;

export const newUserBody = z.strictObject({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9._-]{2,63}$/, 'lowercase letters, digits, dot, dash, underscore'),
  first_name: name,
  last_name: name,
  email: z.email().max(254).nullable().default(null),
  password: passwordInput,
});
export type NewUserBody = z.infer<typeof newUserBody>;

const delivery = z.enum(['set', 'emailed', 'email_failed']);

export const newUserResult = z.object({
  id: z.guid(),
  /** `email_failed`: the account exists; set a temporary password instead. */
  password: delivery,
});

export const passwordResult = z.object({ password: delivery.exclude(['email_failed']) });

export const statusBody = z.strictObject({ status: z.enum(['active', 'disabled']) });
export const statusResult = statusBody;
