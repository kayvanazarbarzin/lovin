// Request/response shapes of the PBX connection admin API (T-219). AMI accounts are write-only:
// the view only says whether a control account is set.
import { z } from 'zod';

const amiAccount = z.object({
  username: z.string().trim().min(1).max(64),
  secret: z.string().min(1).max(256),
});
const context = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

const config = z.object({
  host: z.string().regex(/^[A-Za-z0-9.:_-]{1,253}$/),
  port: z.int().min(1).max(65535),
  tls: z.boolean().default(true),
  timezone: z.string().min(1).max(64).default('Asia/Tehran'),
  inbound_contexts: z.array(context).max(50).default([]),
  outbound_context: context.default('from-internal'),
});

export const createBody = config.extend({
  name: z.string().trim().min(1).max(120),
  events_account: amiAccount,
  control_account: amiAccount.optional(),
  business_unit_id: z.guid().optional(),
});

/** A new pending version: omitted accounts keep the active ones; `control_account: null` removes it. */
export const updateBody = config.extend({
  name: z.string().trim().min(1).max(120).optional(),
  events_account: amiAccount.optional(),
  control_account: amiAccount.nullable().optional(),
});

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
  business_unit_id: z.string().nullable(),
  version: z.int(),
  pending_version: z.int().nullable(),
});

export const testResult = z.object({
  ok: z.boolean(),
  latency_ms: z.int(),
  checks: z.array(z.object({ name: z.string(), ok: z.boolean(), detail: z.string().optional() })),
  version: z.int(),
  state: z.enum(['active', 'failed']),
  mode: z.enum(['gateway', 'api']),
  connection: connectionView,
});

export const idParams = z.object({ id: z.guid() });
