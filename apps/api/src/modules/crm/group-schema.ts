// Customer group contract (docs/api/openapi.yaml: CustomerGroup*). A manual group has no rule; a
// rule or mixed group needs at least one condition set. The kind is fixed when the group is made.
import { normalizePersian } from '@lavin/i18n';
import { z } from 'zod';
import { GROUP_ATTRIBUTES, groupRule } from './group-rules.ts';
import { GROUP_KINDS, type GroupRow } from './group-store.ts';

const name = z.string().trim().min(1).max(120).transform(normalizePersian);

export const groupCreate = z
  .strictObject({
    key: z.string().regex(/^[a-z0-9_]{1,40}$/u),
    name,
    kind: z.enum(GROUP_KINDS),
    rule: groupRule.optional(),
  })
  .refine((input) => (input.kind === 'manual') === !input.rule?.any.length, {
    message: 'a manual group has no rule; a rule or mixed group needs one',
    path: ['rule'],
  });

export const groupPatch = z
  .strictObject({ name: name.optional(), rule: groupRule.optional() })
  .refine((input) => Object.keys(input).length > 0, { message: 'empty patch' });

const ruleOut = z.object({
  any: z.array(
    z.object({
      all: z.array(
        z.object({
          attribute: z.enum(GROUP_ATTRIBUTES),
          op: z.enum(['in', 'not_in']),
          values: z.array(z.string()),
        }),
      ),
    }),
  ),
});

export const groupOut = z.object({
  id: z.guid(),
  key: z.string(),
  name: z.string(),
  kind: z.enum(GROUP_KINDS),
  rule: ruleOut,
  version: z.int(),
  /** False while the worker has not yet applied this version's rule to the accounts. */
  membership_current: z.boolean(),
  /** Members the caller may see (`crm.account.view` scope); list only. */
  members: z.int().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type GroupOut = z.infer<typeof groupOut>;

export const groupAccount = z.object({
  account_id: z.guid(),
  name: z.string(),
  /** Rule members show `rule`; hand-picked ones `include`; hand-excluded ones `exclude`. */
  source: z.enum(['rule', 'include', 'exclude']),
});

export const previewOut = z.object({
  /** Matching accounts in the caller's scope. */
  total: z.int(),
  items: z.array(groupAccount.omit({ source: true })),
});

export function toGroup(row: GroupRow, members?: number): GroupOut {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    kind: row.kind,
    rule: ruleOut.parse(row.rule),
    version: row.version,
    membership_current: row.kind === 'manual' || row.computed_version >= row.version,
    ...(members === undefined ? {} : { members }),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}
