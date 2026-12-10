// Contract of /admin/group-mappings* (T-347): AD group → role template mappings (ADR-003, table
// auth.group_role_mapping). They apply to AD profiles with the groups of the last sync or sign-in.
import { z } from 'zod';
import { BINDING_SCOPES, bindingChoices } from './user-schema.ts';

const id = z.guid();
const GROUP_NAME = /^(?:[A-Za-z0-9][A-Za-z0-9._ -]{0,63}|(?:\/[A-Za-z0-9][A-Za-z0-9._ -]{0,63})+)$/;
// A DN part never holds an escape or a special character (,=+<>#;"\).
const GROUP_DN = /^CN=[^,=+<>#;"\\]{1,64}(?:,(?:CN|OU|DC)=[^,=+<>#;"\\]{1,64}){1,15}$/i;

/** A Keycloak group name or path (`lavin-sales`, `/lavin-sales`) or an AD distinguished name. */
export const groupRef = z
  .string()
  .trim()
  .max(512)
  .refine((value) => GROUP_NAME.test(value) || GROUP_DN.test(value), {
    message: 'expected a group name, a group path or a distinguished name (CN=…)',
  })
  // Directory DNs compare case-insensitively (packages/authz): store one spelling.
  .transform((value) => (GROUP_DN.test(value) ? value.toLowerCase() : value));

export const mappingInput = z
  .strictObject({
    group_ref: groupRef,
    role_id: id,
    scope_type: z.enum(BINDING_SCOPES),
    scope_id: id.nullable(),
  })
  .refine((mapping) => (mapping.scope_type === 'tenant') === (mapping.scope_id === null), {
    message: 'scope_id is required for business_unit and team scopes and must be null otherwise',
    path: ['scope_id'],
  });
export type MappingInput = z.infer<typeof mappingInput>;

export const mappingParams = z.object({ id });

const mapping = z.object({
  id,
  group_ref: z.string(),
  role_id: id,
  scope_type: z.enum(BINDING_SCOPES),
  scope_id: id.nullable(),
});

export const mappingsView = z.object({
  mappings: z.array(mapping),
  /** New mappings to a role with a sensitive permission, waiting for a second approver. */
  pending: z.array(mapping.extend({ requested_by: id, created_at: z.string() })),
  choices: bindingChoices.extend({
    /** Group names seen on AD profiles (last sync or sign-in). */
    groups: z.array(z.string()),
  }),
});
export type MappingsView = z.infer<typeof mappingsView>;

export const mappingResult = z.object({
  status: z.enum(['applied', 'pending_approval', 'rejected']),
  /** The mapping, once it exists. */
  id: id.nullable(),
  request_id: id.nullable(),
});
