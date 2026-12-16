// Request/response shapes of the PBX connection admin API (T-219). AMI accounts are write-only:
// the view only says whether a control account is set. T-551: `driver: 'plugin'` names a plugin
// enabled for the tenant as the driver, with its events secret and an optional control secret
// (both shared with the plugin, write-only); its address comes from the plugin id. T-530:
// `driver: 'grandstream_ucm'` takes the same body as AMI; its accounts are UCM API users.
import { z } from 'zod';
import { pluginId, pluginSecret } from '../plugin-drivers/index.ts';

const amiAccount = z.object({
  username: z.string().trim().min(1).max(64),
  secret: z.string().min(1).max(256),
});
const context = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

const timezone = z.string().min(1).max(64);
const inboundContexts = z.array(context).max(50);

const config = z.object({
  host: z.string().regex(/^[A-Za-z0-9.:_-]{1,253}$/),
  port: z.int().min(1).max(65535),
  tls: z.boolean().default(true),
  timezone: timezone.default('Asia/Tehran'),
  inbound_contexts: inboundContexts.default([]),
  outbound_context: context.default('from-internal'),
});

/** Optional on an account body (AMI when absent), so a `plugin` body can never fall back to it in
 * a union. */
const accountDriver = z.enum(['asterisk_ami', 'grandstream_ucm']).optional();

const name = z.string().trim().min(1).max(120);

const amiCreate = config.extend({
  driver: accountDriver,
  name,
  events_account: amiAccount,
  control_account: amiAccount.optional(),
  business_unit_id: z.guid().optional(),
});

const pluginCreate = z.strictObject({
  driver: z.literal('plugin'),
  timezone: config.shape.timezone,
  inbound_contexts: config.shape.inbound_contexts,
  outbound_context: config.shape.outbound_context,
  plugin_id: pluginId,
  name,
  events_secret: pluginSecret,
  control_secret: pluginSecret.optional(),
  business_unit_id: z.guid().optional(),
});

export const createBody = z.union([pluginCreate, amiCreate]);

/** A new pending version: omitted accounts keep the active ones; `control_account: null` removes it. */
const amiUpdate = config.extend({
  driver: accountDriver,
  name: name.optional(),
  events_account: amiAccount.optional(),
  control_account: amiAccount.nullable().optional(),
});

/** The same for a plugin connection: omitted fields and secrets keep the active ones. */
const pluginUpdate = z.strictObject({
  driver: z.literal('plugin'),
  timezone: timezone.optional(),
  inbound_contexts: inboundContexts.optional(),
  outbound_context: context.optional(),
  name: name.optional(),
  events_secret: pluginSecret.optional(),
  control_secret: pluginSecret.nullable().optional(),
});

export const updateBody = z.union([pluginUpdate, amiUpdate]);
export type PluginCreate = z.infer<typeof pluginCreate>;
export type PluginUpdate = z.infer<typeof pluginUpdate>;

export type ConnectionConfig = z.infer<typeof config>;
export type AmiAccount = z.infer<typeof amiAccount>;

export const connectionView = z.object({
  id: z.guid(),
  name: z.string(),
  driver: z.string(),
  status: z.enum(['connected', 'disconnected', 'disabled', 'error']),
  host: z.string(),
  port: z.int(),
  tls: z.boolean(),
  timezone: z.string(),
  inbound_contexts: z.array(z.string()),
  outbound_context: z.string(),
  has_control_account: z.boolean(),
  /** T-551: the plugin driving a `plugin` connection; null for AMI. */
  plugin_id: z.string().nullable(),
  /** Of a plugin connection: what its last passed test verified (declared ∩ offered). */
  capabilities: z.array(z.string()).optional(),
  business_unit_id: z.string().nullable(),
  version: z.int(),
  pending_version: z.int().nullable(),
});

export const testResult = z.object({
  ok: z.boolean(),
  latency_ms: z.int(),
  checks: z.array(z.object({ name: z.string(), ok: z.boolean(), detail: z.string().optional() })),
  version: z.int(),
  /** `pending` when a plugin test fails: the version stays testable (T-551). */
  state: z.enum(['active', 'failed', 'pending']),
  mode: z.enum(['gateway', 'api']),
  connection: connectionView,
});

export const idParams = z.object({ id: z.guid() });
