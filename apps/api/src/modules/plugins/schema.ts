// /admin/plugins* bodies and answers (T-545, ADR-012 §4): installed plugins, this tenant's switch,
// the request waiting for a second admin, and the scopes a binding may use.
import { z } from 'zod';

const PLUGIN_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*){1,3}$/;
const PERMISSION = /^[a-z_]+\.[a-z_]+\.[a-z_]+$/;
const SCOPE = z.enum(['tenant', 'business_unit', 'team']);
const instant = z.string();

export const pluginParams = z.object({ pluginId: z.string().max(100).regex(PLUGIN_ID) });
export const requestParams = z.object({ id: z.uuid() });

export const enableInput = z
  .strictObject({
    permissions: z
      .array(z.string().regex(PERMISSION))
      .min(1)
      .max(50)
      .refine((keys) => new Set(keys).size === keys.length, 'duplicate permission'),
    scope_type: SCOPE,
    scope_id: z.uuid().nullable(),
  })
  .refine((input) => (input.scope_type === 'tenant') === (input.scope_id === null), {
    message: 'scope_id is required for a business unit or team scope, and only then',
    path: ['scope_id'],
  });
export type EnableInput = z.infer<typeof enableInput>;

const grant = z.object({
  permissions: z.array(z.string()),
  scope_type: SCOPE,
  scope_id: z.uuid().nullable(),
});

export const pluginView = z.object({
  id: z.string(),
  name: z.string(),
  version: z.string(),
  publisher: z.string(),
  license: z.string(),
  permissions: z.array(z.string()),
  egress: z.array(z.string()),
  installed_at: instant,
  tenant: grant
    .extend({
      enabled: z.boolean(),
      plugin_version: z.string(),
      client_id: z.string(),
      changed_at: instant,
    })
    .nullable(),
  pending: grant.extend({ id: z.uuid(), requested_by: z.uuid(), created_at: instant }).nullable(),
});
export type PluginView = z.infer<typeof pluginView>;

export const pluginsView = z.object({
  plugins: z.array(pluginView),
  choices: z.object({
    business_units: z.array(z.object({ id: z.uuid(), name: z.string() })),
    teams: z.array(z.object({ id: z.uuid(), name: z.string(), business_unit_id: z.uuid() })),
  }),
});

export const changeResult = z.object({
  status: z.enum(['pending_approval', 'applied', 'rejected']),
  request_id: z.uuid().nullable(),
});
