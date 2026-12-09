import { SETTING_KEY } from '@lavin/settings';
import { z } from 'zod';

const environment = z.enum(['dev', 'stage', 'prod']).default('prod');
export const keyParams = z.object({ key: z.string().max(128).regex(SETTING_KEY) });
export const nameParams = z.object({ name: z.string().max(128).regex(SETTING_KEY) });

export const listQuery = z.strictObject({
  namespace: z
    .string()
    .max(64)
    .regex(/^[a-z_]+$/)
    .optional(),
  environment,
});

export const setting = z.object({
  key: z.string(),
  label_fa: z.string(),
  value_type: z.string(),
  options: z.array(z.string()).optional(),
  /** For secret_ref settings: the referenced secret's fingerprint, never its value. */
  value: z.unknown(),
  version: z.int().nonnegative(),
  sensitivity: z.enum(['normal', 'sensitive', 'critical']),
  requires_restart: z.boolean(),
  /** A test hook (e.g. a connection test) runs before the value becomes active. */
  has_test: z.boolean(),
});

/** ETag of the active version (`"0"` when the setting has never been set). */
export const ifMatch = z.object({
  'if-match': z
    .string()
    .regex(/^"?\d{1,9}"?$/, 'expected the active version, e.g. "3"')
    .transform((value) => Number(value.replaceAll('"', ''))),
});

export const changeBody = z.strictObject({
  value: z.unknown(),
  environment,
  reason: z.string().max(500).optional(),
});
export const approveBody = z.strictObject({ version: z.int().positive(), environment });
export const rollbackBody = z.strictObject({ to_version: z.int().positive(), environment });

export const changeResult = z.object({
  key: z.string(),
  version: z.int().positive(),
  status: z.enum(['active', 'pending_approval']),
});

export const historyQuery = z.strictObject({
  environment,
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const historyEntry = z.object({
  version: z.int().positive(),
  status: z.enum([
    'draft',
    'testing',
    'pending_approval',
    'active',
    'superseded',
    'failed',
    'rolled_back',
  ]),
  /** Secret references are shown as the secret's fingerprint, as in the list. */
  value: z.unknown(),
  actor_id: z.uuid(),
  approved_by: z.uuid().nullable(),
  created_at: z.iso.datetime({ offset: true }),
  activated_at: z.iso.datetime({ offset: true }).nullable(),
});

export const testBody = z.strictObject({ value: z.unknown(), environment });
export const testResult = z.object({ ok: z.boolean(), reason: z.string().optional() });

export const secretBody = z.strictObject({ value: z.string().min(1).max(8192) });
export const secretResult = z.object({
  fingerprint: z.string(),
  rotated_at: z.iso.datetime({ offset: true }),
});
export const secretList = z.object({
  items: z.array(secretResult.extend({ name: z.string() })),
});

export type ChangeResult = z.infer<typeof changeResult>;
