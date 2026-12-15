// Edge validation for /channels/accounts (T-202). Credentials are accepted in requests only and
// never appear in a response schema. T-551: a plugin account takes two secrets the admin also sets
// in the plugin: the signing secret (Lavin → plugin) and the webhook secret (plugin → Lavin).
// T-531: a Kavenegar SMS account takes its API key and sending line; it always polls. An
// admin-defined SMS panel (`sms_http`) takes its whole definition (templates + secrets, re-entered
// on every change); its mode follows the definition's inbound mode.
import { emailSettingsSchema, kavenegarCredentialsSchema } from '@lavin/channel-gateway';
import { normalizePersian } from '@lavin/i18n';
import { smsHttpSchema } from '@lavin/settings';
import { z } from 'zod';
import { pluginId, pluginSecret } from '../plugin-drivers/index.ts';

const displayName = z.string().trim().min(1).max(200).transform(normalizePersian);
const mode = z.enum(['webhook', 'polling']);
export const botCredentials = z.strictObject({
  token: z.string().regex(/^\d{1,20}:[\w-]{10,200}$/),
});

/** A shared HMAC secret: printable ASCII without spaces, long enough to resist guessing. */
const pluginCredentials = z.strictObject({
  signing_secret: pluginSecret,
  webhook_secret: pluginSecret,
});
/** On a new version: an omitted secret keeps the stored one. */
const pluginCredentialsUpdate = pluginCredentials
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'one secret at least');

export const createBody = z.discriminatedUnion('provider', [
  z.strictObject({
    provider: z.enum(['bale', 'telegram']),
    display_name: displayName,
    mode: mode.default('webhook'),
    business_unit_id: z.guid().optional(),
    credentials: botCredentials,
  }),
  z.strictObject({
    provider: z.literal('email'),
    display_name: displayName,
    mode: z.literal('polling').default('polling'),
    business_unit_id: z.guid().optional(),
    credentials: emailSettingsSchema,
  }),
  z.strictObject({
    provider: z.literal('plugin'),
    plugin_id: pluginId,
    display_name: displayName,
    mode: z.literal('webhook').default('webhook'),
    business_unit_id: z.guid().optional(),
    credentials: pluginCredentials,
  }),
  z.strictObject({
    provider: z.literal('kavenegar'),
    display_name: displayName,
    mode: z.literal('polling').default('polling'),
    business_unit_id: z.guid().optional(),
    credentials: kavenegarCredentialsSchema,
  }),
  z.strictObject({
    provider: z.literal('sms_http'),
    display_name: displayName,
    business_unit_id: z.guid().optional(),
    credentials: smsHttpSchema,
  }),
]);

export const updateBody = z.strictObject({
  display_name: displayName,
  mode: mode.optional(),
  /** Omitted = keep the latest version's credential. */
  credentials: z
    .union([
      botCredentials,
      pluginCredentialsUpdate,
      emailSettingsSchema,
      kavenegarCredentialsSchema,
      smsHttpSchema,
    ])
    .optional(),
});

export const testBody = z
  .strictObject({
    /** Bale chat id, email address or (Kavenegar) mobile number that receives one test message
     * (verifies `text`). */
    test_recipient: z.string().trim().min(1).max(320).optional(),
    /** Bot channel (`@name` or id) the bot must administer; verifies `channel_post` (AT-04). */
    test_channel: z
      .string()
      .regex(/^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{3,31})$/)
      .optional(),
  })
  .default({});

export const rollbackBody = z.strictObject({ version: z.number().int().min(1) });
export const idParams = z.object({ id: z.guid() });

export const accountView = z.object({
  id: z.guid(),
  /** `plugin` (T-548): an account driven by a plugin adapter; `kavenegar` and `sms_http` (T-531):
   * an SMS line at Kavenegar or at a panel the admin defined. */
  provider: z.enum([
    'bale',
    'rubika',
    'telegram',
    'email',
    'webchat',
    'plugin',
    'kavenegar',
    'sms_http',
  ]),
  display_name: z.string(),
  mode,
  status: z.enum(['active', 'disabled', 'degraded']),
  health: z.enum(['unknown', 'up', 'down']),
  /** Active version; 0 = none activated yet. */
  version: z.number().int(),
  pending_version: z.number().int().nullable(),
  webhook_url: z.string().optional(),
  /** Plugin accounts (T-551): the driver, and the path the plugin posts inbound messages to (its
   * last segment is the alias the plugin developer needs). */
  plugin_id: z.string().optional(),
  webhook_path: z.string().optional(),
  credential_fingerprint: z.string().nullable(),
  capabilities: z.record(
    z.string(),
    z.object({ supported: z.boolean().optional(), verified_at: z.string().nullable().optional() }),
  ),
});

export const testResult = z.object({
  ok: z.boolean(),
  latency_ms: z.number().int(),
  checks: z.array(z.object({ name: z.string(), ok: z.boolean(), detail: z.string().optional() })),
  version: z.number().int(),
  /** `pending` when a plugin test fails: the version stays testable (T-551). */
  state: z.enum(['active', 'failed', 'pending']),
  account: accountView,
});
