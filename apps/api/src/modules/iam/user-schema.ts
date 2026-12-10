// Contract of /admin/users* (T-346): the user picker and a user's role bindings.
import { z } from 'zod';

const id = z.guid();
const ids = z
  .string()
  .max(3_800)
  .transform((value) => value.split(',').filter(Boolean))
  .pipe(z.array(id).max(100));

export const userListQuery = z.object({
  q: z.string().trim().max(100).optional(),
  /** Comma-separated profile ids, e.g. the authors of setting versions. */
  ids: ids.optional(),
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const userSummary = z.object({
  id,
  username: z.string(),
  display_name: z.string(),
  email: z.string().nullable(),
  source: z.enum(['ad', 'local']),
  status: z.enum(['active', 'disabled']),
  directory_active: z.boolean(),
});
export type UserSummary = z.infer<typeof userSummary>;

export const userList = z.object({
  items: z.array(userSummary),
  next_cursor: z.string().nullable(),
});

export const userParams = z.object({ id });

export const BINDING_SCOPES = ['tenant', 'business_unit', 'team'] as const;
export const bindingInput = z
  .strictObject({
    role_id: id,
    scope_type: z.enum(BINDING_SCOPES),
    scope_id: id.nullable(),
  })
  .refine((binding) => (binding.scope_type === 'tenant') === (binding.scope_id === null), {
    message: 'scope_id is required for business_unit and team scopes and must be null otherwise',
    path: ['scope_id'],
  });
export type BindingInput = z.infer<typeof bindingInput>;

export const rolesBody = z.strictObject({ bindings: z.array(bindingInput).max(50) });

/** ETag of the binding set the editor started from (GET …/roles). */
export const rolesIfMatch = z.object({
  'if-match': z
    .string()
    .regex(/^"?[A-Za-z0-9_-]{8,64}"?$/, 'expected the ETag of GET /admin/users/{id}/roles')
    .transform((value) => value.replaceAll('"', '')),
});

export const approveBody = z.strictObject({ request_id: id });

/** Roles and scopes a binding or a group mapping may name. */
export const bindingChoices = z.object({
  roles: z.array(z.object({ id, key: z.string(), name: z.string(), sensitive: z.boolean() })),
  business_units: z.array(z.object({ id, name: z.string() })),
  teams: z.array(z.object({ id, name: z.string(), business_unit_id: id })),
});

const binding = z.object({
  id,
  role_id: id,
  scope_type: z.enum(BINDING_SCOPES),
  scope_id: id.nullable(),
  valid_until: z.string().nullable(),
});

export const rolesView = z.object({
  user: userSummary,
  etag: z.string(),
  bindings: z.array(binding),
  /** A change that grants a sensitive permission, waiting for a second approver. */
  pending: z
    .object({
      id,
      requested_by: id,
      created_at: z.string(),
      bindings: z.array(z.object({ role_id: id, scope_type: z.string(), scope_id: id.nullable() })),
    })
    .nullable(),
  choices: bindingChoices,
});
export type RolesView = z.infer<typeof rolesView>;

export const changeResult = z.object({
  status: z.enum(['applied', 'pending_approval']),
  request_id: id.nullable(),
});
